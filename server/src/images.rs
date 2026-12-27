//! The image proxy. The browser never fetches art from a third party: it asks `/img/...`, and
//! Aethertap fetches from the hosts listed here only, keeping each image on disk.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use axum::body::Body;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::outside::{ANSWER_CAP, Unread, read_capped};
use crate::time;

/// The host MPC Autofill's pictures live at; only its fetches are gated and asked again.
const GOOGLE_HOST: &str = "https://lh3.googleusercontent.com/";

/// The width a scan's picture is asked at when its place is probed: a small copy, quick to fetch.
const PROBE_WIDTH: u32 = 64;

/// The Google Drive address of an MPC Autofill scan: full size (`=s0`) when `width` is none, else
/// a small copy at that width, clamped as the proxy serves them.
pub fn mpc_address(id: &str, width: Option<u32>) -> String {
    let size = width.map_or_else(|| "s0".to_owned(), |w| format!("w{}", w.clamp(64, 2400)));
    format!("{GOOGLE_HOST}d/{id}={size}")
}

/// Full size MPC Autofill art, for exports.
pub fn mpc_full(id: &str) -> String {
    mpc_address(id, None)
}

/// The address an MPC Autofill scan is served at through the proxy, with the picture's ending
/// `.jpg`; a small copy when `width` is given, full size when none. Both the ending and the plain
/// id answer the same picture; decks and phones hold the plain one.
pub fn mpc_image(id: &str, width: Option<u32>) -> String {
    match width {
        Some(w) => format!("/img/mpc/{id}.jpg?w={w}"),
        None => format!("/img/mpc/{id}.jpg"),
    }
}

/// The Google Drive id of an `/img/mpc/` address: the picture's ending `.jpg` is taken off when it
/// is there, so both forms of the address are the same picture.
fn scan_id(rest: &str) -> &str {
    rest.strip_suffix(".jpg").unwrap_or(rest)
}

/// Full originals are kept apart from the small screen images, in this folder under `img/`, so
/// the cleanup can tell them: these go by their age, the small ones by the room they take.
const FULL_DIR: &str = "full";

/// How long a full original is kept after its last use.
const KEEP_FULL: i64 = time::DAY;

/// How much room the small pictures may take; past it, the longest unused go first.
const SMALL_CAP: u64 = 10_000_000_000;

/// Whether the address is a full original, kept in `img/full/`: full size MPC art, the `=s0`
/// file, or a Scryfall PNG, the picture exports print from, or a copy squared from one.
fn is_full(url: &str) -> bool {
    if let Some(rest) = url.strip_prefix("https://lh3.googleusercontent.com/d/") {
        return rest.ends_with("=s0");
    }
    url.starts_with("https://cards.scryfall.io/png/")
}

/// Whether the address is a small MPC copy: a Google Drive file asked for at a width.
fn small_mpc(url: &str) -> bool {
    url.strip_prefix("https://lh3.googleusercontent.com/d/")
        .and_then(|rest| rest.rsplit_once('='))
        .is_some_and(|(_, size)| size.starts_with('w'))
}

/// The folder a cached image is kept in: the full originals apart from the small screen images.
fn cache_dir(state: &AppState, url: &str) -> PathBuf {
    let dir = state.data.join("img");
    if is_full(url) {
        dir.join(FULL_DIR)
    } else {
        dir
    }
}

/// Notes that a kept picture was used, by its file's time, which the cleanup goes by. Once an
/// hour is enough for it, and spares the disk a write on every picture shown.
fn touch(file: &Path) {
    let recent = std::fs::metadata(file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|age| age.as_secs() < 3600);
    if !recent {
        let _ = set_now(file);
    }
}

#[derive(Deserialize)]
pub struct ImageQuery {
    /// Scryfall's version stamp, kept so a changed image is fetched again.
    v: Option<String>,
    /// Width for MPC Autofill art; full size when absent.
    w: Option<u32>,
    /// A Scryfall card with its rounded corners filled square, for the print preview.
    #[serde(default)]
    square: bool,
}

/// The upstream address for an `/img` path, or none when it is not on the list.
fn upstream(kind: &str, rest: &str, q: &ImageQuery) -> Option<String> {
    let safe = |s: &str, extra: &[char]| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
    };
    match kind {
        // https://cards.scryfall.io/{size}/{face}/{a}/{b}/{id}.{ext}
        "scryfall" if safe(rest, &['/', '-', '.', '_']) && !rest.contains("..") => {
            let mut url = format!("https://cards.scryfall.io/{rest}");
            if let Some(v) =
                q.v.as_deref()
                    .filter(|v| v.chars().all(|c| c.is_ascii_digit()))
            {
                url.push('?');
                url.push_str(v);
            }
            Some(url)
        }
        // Scryfall's mana and card symbols, such as W.svg or 2W.svg.
        "symbol"
            if rest.strip_suffix(".svg").is_some_and(|n| {
                !n.is_empty()
                    && n.chars()
                        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            }) =>
        {
            Some(format!("https://svgs.scryfall.io/card-symbols/{rest}"))
        }
        // A Google Drive file id; lh3 serves it with CORS and without the download page. The
        // picture's ending `.jpg` may be on the address or off: both are the same picture.
        "mpc" if safe(scan_id(rest), &['-', '_']) => Some(mpc_address(scan_id(rest), q.w)),
        _ => None,
    }
}

/// The kind of an image, told by its first bytes. The five kinds a news picture may be; an SVG
/// is never one of them, and is told by its own bytes below.
pub(crate) fn sniff(bytes: &[u8]) -> &'static str {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xFF, 0xD8, 0xFF, ..] => "image/jpeg",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "image/webp",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
        // AVIF and its slideshow kind: the file type box naming the brand.
        [
            _,
            _,
            _,
            _,
            b'f',
            b't',
            b'y',
            b'p',
            b'a',
            b'v',
            b'i',
            b'f' | b's',
            ..,
        ] => "image/avif",
        _ if bytes.trim_ascii_start().starts_with(b"<svg")
            || bytes.trim_ascii_start().starts_with(b"<?xml") =>
        {
            "image/svg+xml"
        }
        _ => "application/octet-stream",
    }
}

/// The name a cached image is kept under: the hex SHA-256 of its address.
pub fn cache_path(dir: &Path, url: &str) -> PathBuf {
    dir.join(hex::encode(Sha256::digest(url.as_bytes())))
}

/// Two requests for the same uncached image may be writing at once, so each write gets its own
/// temp name before it renames onto the cache file.
pub(crate) fn partial_path(file: &Path) -> PathBuf {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    file.with_extension(format!(
        "partial-{}",
        WRITES.fetch_add(1, Ordering::Relaxed)
    ))
}

/// The image a request asks for, fetched at its host only when it is not kept yet.
pub async fn serve(
    State(state): State<AppState>,
    UrlPath((kind, rest)): UrlPath<(String, String)>,
    Query(q): Query<ImageQuery>,
) -> AppResult<Response> {
    let url = upstream(&kind, &rest, &q).ok_or(AppError::NotFound)?;
    if q.square && kind == "scryfall" {
        return Ok(image_response(square(&state, &url).await?));
    }
    Ok(image_response(cached(&state, &url).await?))
}

/// The card with square corners, made once from the cached image and kept with it: a square made
/// from a full original is kept with the full originals.
async fn square(state: &AppState, url: &str) -> AppResult<Vec<u8>> {
    let keyed = format!("{url}#square");
    let file = cache_path(&cache_dir(state, &keyed), &keyed);
    if let Ok(bytes) = tokio::fs::read(&file).await {
        // A file left empty or broken by a power cut is no picture: it is made again from the
        // original.
        if sniff(&bytes) != "application/octet-stream" {
            touch(&file);
            return Ok(bytes);
        }
    }
    let original = cached(state, url).await?;
    let made = tokio::task::spawn_blocking(move || crate::export::square_preview(&original))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    let partial = partial_path(&file);
    tokio::fs::write(&partial, &made)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::fs::rename(&partial, &file)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(made)
}

/// The image at an address on the list, from the disk cache, or fetched and kept there.
pub async fn cached(state: &AppState, url: &str) -> AppResult<Vec<u8>> {
    let dir = cache_dir(state, url);
    let file = cache_path(&dir, url);
    if let Ok(bytes) = tokio::fs::read(&file).await {
        // A file left empty or broken by a power cut is no picture: it is fetched again, rather
        // than served and kept for a year.
        if sniff(&bytes) != "application/octet-stream" {
            touch(&file);
            return Ok(bytes);
        }
    }
    let bytes = fetch(state, url).await?;
    let bytes = to_jpeg(url, bytes).await?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let partial = partial_path(&file);
    let mut out = tokio::fs::File::create(&partial)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    out.write_all(&bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    out.flush()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::fs::rename(&partial, &file)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(bytes)
}

/// A small MPC copy, a request with a width, that arrives as a PNG is kept and served as a JPEG,
/// the format the screens use. Anything else, the full originals among them, passes through.
async fn to_jpeg(url: &str, bytes: Vec<u8>) -> AppResult<Vec<u8>> {
    if sniff(&bytes) != "image/png" || !small_mpc(url) {
        return Ok(bytes);
    }
    let original = bytes.clone();
    let converted: AppResult<Vec<u8>> = tokio::task::spawn_blocking(move || {
        let decoded = image::load_from_memory(&bytes)
            .map_err(|e| AppError::Internal(format!("art: {e}")))?
            .to_rgb8();
        let (w, h) = decoded.dimensions();
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, crate::export::JPEG_QUALITY)
            .encode(&decoded, w, h, image::ExtendedColorType::Rgb8)
            .map_err(|e| AppError::Internal(format!("art: {e}")))?;
        Ok(out)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?;
    // A PNG that will not decode is served and kept as it is, rather than not at all.
    match converted {
        Ok(out) => Ok(out),
        Err(_) => Ok(original),
    }
}

/// Whether a scan's picture can be had: yes, a clear no, or too busy to tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    /// The picture can be had.
    Had,
    /// A clear no: the host says the file is not there, or answers with no picture at all.
    No,
    /// Google could not be asked: it asked to slow down again, failed, or could not be reached.
    Busy,
}

/// Asks for one scan's picture at the probe width, through the cache as the browser's own ask went,
/// and tells whether it can be had.
pub async fn probe(state: &AppState, id: &str) -> Probe {
    match cached(state, &mpc_address(id, Some(PROBE_WIDTH))).await {
        Ok(_) => Probe::Had,
        Err(e) => outcome(&e),
    }
}

/// How a failed ask reads: a clear no only on a 4xx of its own other than 429, or on an answer
/// that is no picture; a 429 again, a 5xx, no connection, or anything else is too busy to tell.
fn outcome(error: &AppError) -> Probe {
    match error {
        AppError::NoPicture => Probe::No,
        AppError::Outside { status, .. } if matches!(status, 400..=499) && *status != 429 => {
            Probe::No
        }
        _ => Probe::Busy,
    }
}

/// How many pictures may be on their way to Google at once, across all of Aethertap: Google may
/// slow the server down, so no more of its pictures go at a time than these.
const GOOGLE_PAR: usize = 8;
/// The gate on Google's pictures, held by every fetch of one while it is on its way.
static GOOGLE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(GOOGLE_PAR);

async fn fetch(state: &AppState, url: &str) -> AppResult<Vec<u8>> {
    // Only Google's host is gated, and asked once more after a 429; the others answer once.
    fetch_gated(state, url, url.starts_with(GOOGLE_HOST)).await
}

/// The fetch behind the Google gate: at most eight pictures at a time go to it, and a 429 is
/// asked once more, a second later. `gated` is false for the other hosts, which answer once.
async fn fetch_gated(state: &AppState, url: &str, gated: bool) -> AppResult<Vec<u8>> {
    // The permit is held while the picture is on its way, the retry and the reading among them.
    let _permit = if gated {
        Some(
            GOOGLE
                .acquire()
                .await
                .map_err(|e| AppError::Internal(e.to_string()))?,
        )
    } else {
        None
    };
    let mut response = send(state, url).await?;
    if gated && response.status() == StatusCode::TOO_MANY_REQUESTS {
        // A 429 is asked once more, a second later; a second 429 stands for the ask.
        tokio::time::sleep(Duration::from_secs(1)).await;
        response = send(state, url).await?;
    }
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::Outside {
            service: "Image host",
            status: status.as_u16(),
            detail: status.to_string(),
        });
    }
    if response
        .content_length()
        .is_some_and(|n| n > ANSWER_CAP as u64)
    {
        return Err(AppError::bad("Image too large"));
    }
    let bytes = read_capped(&mut response, ANSWER_CAP)
        .await
        .map_err(|e| match e {
            Unread::TooLarge => AppError::bad("Image too large"),
            Unread::Failed(e) => AppError::Outside {
                service: "Image host",
                status: 0,
                detail: e.to_string(),
            },
        })?;
    if sniff(&bytes) == "application/octet-stream" {
        return Err(AppError::NoPicture);
    }
    Ok(bytes)
}

async fn send(state: &AppState, url: &str) -> AppResult<reqwest::Response> {
    state
        .outside
        .client()
        .get(url)
        .send()
        .await
        .map_err(|e| AppError::Outside {
            service: "Image host",
            status: 0,
            detail: e.to_string(),
        })
}

pub(crate) fn image_response(bytes: Vec<u8>) -> Response {
    let mime = sniff(&bytes);
    let mut response = Body::from(bytes).into_response();
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    // An SVG opened on its own runs in Aethertap's origin; nothing in an image may script.
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    // The address names the exact image, version included, so it never changes.
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    response
}

/// Sets a file's time to now.
fn set_now(path: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .set_modified(SystemTime::now())
}

/// Cleans the picture cache, at start and then once a day: the full originals not used for a
/// day go, and the small pictures past their room, the longest unused first. News pictures are
/// kept with their stories and are not touched.
pub async fn tidy(data: &Path) {
    let img = data.join("img");
    // Upscaled and prepared art, which exports once left here, is made anew by each of them.
    for left in ["upscaled", "print"] {
        let _ = tokio::fs::remove_dir_all(img.join(left)).await;
    }
    let cleaned = tokio::task::spawn_blocking(move || {
        let cutoff = u64::try_from(time::now() - KEEP_FULL).unwrap_or(0);
        let cutoff = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(cutoff);
        for (at, _, path) in files(&img.join(FULL_DIR)) {
            if at < cutoff {
                delete(&path);
            }
        }
        trim(&img, SMALL_CAP);
    })
    .await;
    if let Err(e) = cleaned {
        tracing::warn!("image cleanup: {e}");
    }
}

/// The files of one folder, each with its last use and its size; its folders are left out.
fn files(dir: &Path) -> Vec<(SystemTime, u64, PathBuf)> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok().filter(std::fs::Metadata::is_file)?;
            Some((meta.modified().ok()?, meta.len(), entry.path()))
        })
        .collect()
}

/// Deletes the longest unused files of one folder until the rest fit in `cap` bytes.
fn trim(dir: &Path, cap: u64) {
    let mut kept = files(dir);
    kept.sort();
    let mut size: u64 = kept.iter().map(|(_, len, _)| len).sum();
    for (_, len, path) in kept {
        if size <= cap {
            break;
        }
        delete(&path);
        size -= len;
    }
}

fn delete(path: &Path) {
    if let Err(e) = std::fs::remove_file(path) {
        tracing::warn!("image cleanup {}: {e}", path.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(v: Option<&str>, w: Option<u32>) -> ImageQuery {
        ImageQuery {
            v: v.map(str::to_owned),
            w,
            square: false,
        }
    }

    #[test]
    fn only_listed_hosts_and_safe_paths() {
        assert_eq!(
            upstream(
                "scryfall",
                "large/front/a/5/a577ba08-0aa8-45be-aa83-d5078770127c.jpg",
                &q(Some("1783908078"), None)
            )
            .as_deref(),
            Some(
                "https://cards.scryfall.io/large/front/a/5/a577ba08-0aa8-45be-aa83-d5078770127c.jpg?1783908078"
            )
        );
        assert_eq!(
            upstream(
                "mpc",
                "1O6s0C_XyLXsrGQEhg04kSPnWhjqMMBCE",
                &q(None, Some(400))
            )
            .as_deref(),
            Some("https://lh3.googleusercontent.com/d/1O6s0C_XyLXsrGQEhg04kSPnWhjqMMBCE=w400")
        );
        assert_eq!(upstream("evil", "x", &q(None, None)), None);
        assert_eq!(
            upstream("scryfall", "../../etc/passwd", &q(None, None)),
            None
        );
        assert_eq!(upstream("scryfall", "a?b=c", &q(None, None)), None);
        assert_eq!(upstream("mpc", "id/../x", &q(None, None)), None);
        // A version that is not a number is dropped, not passed on.
        assert_eq!(
            upstream("scryfall", "png/front/a/b/c.png", &q(Some("1&x=y"), None)).as_deref(),
            Some("https://cards.scryfall.io/png/front/a/b/c.png")
        );
    }

    #[test]
    fn sniffs_the_three_formats() {
        assert_eq!(sniff(&[0x89, b'P', b'N', b'G', 0, 0]), "image/png");
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), "image/webp");
        assert_eq!(sniff(b"<html>"), "application/octet-stream");
        assert_eq!(sniff(b"  <svg xmlns=\"x\"/>"), "image/svg+xml");
    }
    #[test]
    fn sniffs_gif_and_avif_too() {
        assert_eq!(sniff(b"GIF89a\0\0\0"), "image/gif");
        assert_eq!(sniff(b"GIF87a\0\0\0"), "image/gif");
        assert_eq!(sniff(b"\0\0\0\0ftypavif...."), "image/avif");
        assert_eq!(sniff(b"\0\0\0\0ftypavis...."), "image/avif");
        // An SVG is never one of the news picture kinds.
        assert_eq!(sniff(b"<svg xmlns=\"x\"/>"), "image/svg+xml");
    }
    #[tokio::test]
    async fn the_news_pictures_are_left_alone() {
        let dir = tempfile::TempDir::new().unwrap();
        let news = dir.path().join("img").join("news");
        std::fs::create_dir_all(&news).unwrap();
        // A big, old, cache-named file: the kind the cleanup takes elsewhere. A news picture is
        // kept until its story goes, so the cleanup does not touch it.
        let file = news.join(name('a'));
        write_test_image(&file, false, 3288, 4488);
        age(&file, 11);
        tidy(dir.path()).await;
        assert!(file.exists(), "a news picture was moved or deleted");
    }

    #[test]
    fn symbols_only_by_plain_name() {
        assert_eq!(
            upstream("symbol", "2W.svg", &q(None, None)).as_deref(),
            Some("https://svgs.scryfall.io/card-symbols/2W.svg")
        );
        assert_eq!(upstream("symbol", "../x.svg", &q(None, None)), None);
        assert_eq!(upstream("symbol", "w.svg", &q(None, None)), None);
        assert_eq!(upstream("symbol", "W.png", &q(None, None)), None);
    }

    /// A cache file name: 64 characters, one letter here repeated.
    fn name(c: char) -> String {
        std::iter::repeat_n(c, 64).collect()
    }

    /// Writes an image of the given size, as a PNG or a JPEG, for these tests.
    fn write_test_image(path: &Path, png: bool, w: u32, h: u32) {
        use image::ImageEncoder;
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba([10, 20, 30, 255]));
        let mut out = Vec::new();
        if png {
            image::codecs::png::PngEncoder::new(&mut out)
                .write_image(&img, w, h, image::ExtendedColorType::Rgba8)
                .unwrap();
        } else {
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
                .encode(
                    &image::DynamicImage::ImageRgba8(img).to_rgb8(),
                    w,
                    h,
                    image::ExtendedColorType::Rgb8,
                )
                .unwrap();
        }
        std::fs::write(path, out).unwrap();
    }

    /// Ages a file, as a use long past would have left it.
    fn age(file: &Path, days: u64) {
        let when = SystemTime::now() - std::time::Duration::from_secs(days * 24 * 3600);
        std::fs::OpenOptions::new()
            .write(true)
            .open(file)
            .unwrap()
            .set_modified(when)
            .unwrap();
    }

    #[test]
    fn full_originals_are_told_by_their_address() {
        assert!(is_full("https://lh3.googleusercontent.com/d/abc=s0"));
        assert!(!is_full("https://lh3.googleusercontent.com/d/abc=w400"));
        assert!(is_full(
            "https://cards.scryfall.io/png/front/a/b/c.png?1783908078"
        ));
        // A square made from a full original is kept with the full originals.
        assert!(is_full(
            "https://cards.scryfall.io/png/front/a/b/c.png?1783908078#square"
        ));
        assert!(!is_full(
            "https://cards.scryfall.io/normal/front/a/b/c.jpg?1783908078"
        ));
        assert!(!is_full("https://cards.scryfall.io/large/front/a/b/c.jpg"));
        assert!(small_mpc("https://lh3.googleusercontent.com/d/abc=w400"));
        assert!(!small_mpc("https://lh3.googleusercontent.com/d/abc=s0"));
        assert!(!small_mpc("https://cards.scryfall.io/png/front/a/b/c.png"));
    }

    #[tokio::test]
    async fn the_cleanup_takes_unused_full_originals_and_art_exports_left() {
        let dir = tempfile::TempDir::new().unwrap();
        let img = dir.path().join("img");
        let put = |folder: &str, c: char, days: u64| {
            let file = img.join(folder).join(name(c));
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "art").unwrap();
            age(&file, days);
            file
        };
        let (old, recent) = (put(FULL_DIR, 'a', 2), put(FULL_DIR, 'b', 0));
        // A use of an old one renews it.
        let used = put(FULL_DIR, 'c', 2);
        touch(&used);
        let small = put("", 'd', 400);
        let left = [put("print", 'e', 0), put("upscaled", 'f', 0)];

        tidy(dir.path()).await;

        assert!(!old.exists());
        assert!(recent.exists() && used.exists() && small.exists());
        assert!(!left.iter().any(|file| file.exists()));
    }

    #[test]
    fn small_pictures_past_their_room_go_longest_unused_first() {
        let dir = tempfile::TempDir::new().unwrap();
        let files: Vec<PathBuf> = [('a', 1), ('b', 3), ('c', 2)]
            .map(|(c, days)| {
                let file = dir.path().join(name(c));
                std::fs::write(&file, [0; 100]).unwrap();
                age(&file, days);
                file
            })
            .into();
        // A folder beside them, the full originals', is not theirs to count or delete.
        std::fs::create_dir(dir.path().join(FULL_DIR)).unwrap();
        trim(dir.path(), 200);
        assert_eq!([0, 1, 2].map(|n| files[n].exists()), [true, false, true]);
        trim(dir.path(), 100);
        assert_eq!([0, 1, 2].map(|n| files[n].exists()), [true, false, false]);
    }

    #[tokio::test]
    async fn a_small_png_copy_becomes_a_jpeg() {
        let dir = tempfile::TempDir::new().unwrap();
        let png = {
            let path = dir.path().join("p.png");
            write_test_image(&path, true, 100, 137);
            std::fs::read(&path).unwrap()
        };
        let jpg = {
            let path = dir.path().join("p.jpg");
            write_test_image(&path, false, 100, 137);
            std::fs::read(&path).unwrap()
        };
        let small = "https://lh3.googleusercontent.com/d/abc=w400";
        let out = to_jpeg(small, png.clone()).await.unwrap();
        assert_eq!(sniff(&out), "image/jpeg");
        // A full original is never converted, and a JPEG copy passes through.
        assert_eq!(
            to_jpeg("https://lh3.googleusercontent.com/d/abc=s0", png.clone())
                .await
                .unwrap(),
            png
        );
        assert_eq!(to_jpeg(small, jpg.clone()).await.unwrap(), jpg);
    }

    #[tokio::test]
    async fn a_broken_kept_file_is_fetched_again() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // A small local server that answers with a picture's first bytes.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut asked = [0; 1024];
                    let _ = stream.read(&mut asked).await;
                    let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png.len()
                    );
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(&png).await;
                });
            }
        });
        let dir = tempfile::TempDir::new().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let url = format!("http://{at}/pic.png");
        let file = cache_path(&cache_dir(&state, &url), &url);
        // A file left empty by a power cut: no picture in it, and the next ask must not serve
        // it as one.
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"").unwrap();
        let bytes = cached(&state, &url).await.unwrap();
        assert_eq!(sniff(&bytes), "image/png");
        // And the kept file holds the picture now, so the next read stands.
        let kept = std::fs::read(&file).unwrap();
        assert_eq!(sniff(&kept), "image/png");
    }

    #[test]
    fn both_address_forms_are_the_same_picture_and_the_same_kept_file() {
        let plain = upstream("mpc", "abc", &q(None, Some(400)));
        let ending = upstream("mpc", "abc.jpg", &q(None, Some(400)));
        assert_eq!(plain, ending);
        assert_eq!(
            plain.as_deref(),
            Some("https://lh3.googleusercontent.com/d/abc=w400")
        );
        // The kept file is named by the address, so both forms keep the one picture.
        assert_eq!(
            cache_path(Path::new("img"), plain.as_deref().unwrap()),
            cache_path(Path::new("img"), ending.as_deref().unwrap())
        );
        // The full size form is the same too.
        assert_eq!(
            upstream("mpc", "abc.jpg", &q(None, None)),
            Some(mpc_full("abc"))
        );
    }

    #[test]
    fn the_addresses_written_carry_the_pictures_ending() {
        assert_eq!(mpc_image("abc", Some(600)), "/img/mpc/abc.jpg?w=600");
        assert_eq!(mpc_image("abc", None), "/img/mpc/abc.jpg");
    }

    #[test]
    fn a_clear_no_and_a_busy_ask_are_told_apart() {
        let outside = |status: u16| AppError::Outside {
            service: "Image host",
            status,
            detail: String::new(),
        };
        // A clear no: a 4xx of its own other than 429, or an answer that is no picture.
        assert_eq!(outcome(&outside(403)), Probe::No);
        assert_eq!(outcome(&outside(404)), Probe::No);
        assert_eq!(outcome(&outside(410)), Probe::No);
        assert_eq!(outcome(&AppError::NoPicture), Probe::No);
        // A 429 again, a 5xx, no connection, or anything else is too busy to tell.
        assert_eq!(outcome(&outside(429)), Probe::Busy);
        assert_eq!(outcome(&outside(500)), Probe::Busy);
        assert_eq!(outcome(&outside(0)), Probe::Busy);
        assert_eq!(outcome(&AppError::bad("Image too large")), Probe::Busy);
    }

    /// A small local server for the fetch tests: it answers each ask in turn with what `answers`
    /// names, the last one standing for every ask after it.
    async fn fetch_server(answers: Vec<&'static str>) -> std::net::SocketAddr {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        let asked = std::sync::Arc::new(AtomicUsize::new(0));
        let answers = std::sync::Arc::new(answers);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let (asked, answers) = (
                    std::sync::Arc::clone(&asked),
                    std::sync::Arc::clone(&answers),
                );
                tokio::spawn(async move {
                    let mut buf = [0; 1024];
                    let _ = stream.read(&mut buf).await;
                    let n = asked.fetch_add(1, Ordering::Relaxed);
                    let answer = answers
                        .get(n)
                        .copied()
                        .unwrap_or_else(|| answers[answers.len() - 1]);
                    let (head, body): (String, Vec<u8>) = match answer {
                        "429" => (
                            "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                .to_owned(),
                            Vec::new(),
                        ),
                        "text" => (
                            "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\n"
                                .to_owned(),
                            b"oops".to_vec(),
                        ),
                        _ => (
                            "HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n"
                                .to_owned(),
                            vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                        ),
                    };
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(&body).await;
                });
            }
        });
        at
    }

    #[tokio::test]
    async fn a_429_from_google_is_asked_once_more_a_second_later() {
        let at = fetch_server(vec!["429", "pic"]).await;
        let dir = tempfile::TempDir::new().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let url = format!("http://{at}/pic.png");
        let started = std::time::Instant::now();
        let bytes = fetch_gated(&state, &url, true).await.unwrap();
        assert_eq!(sniff(&bytes), "image/png");
        // The second ask came a second after the first.
        assert!(started.elapsed() >= Duration::from_secs(1));
    }

    #[tokio::test]
    async fn a_second_429_stands_for_the_ask() {
        let at = fetch_server(vec!["429"]).await;
        let dir = tempfile::TempDir::new().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let url = format!("http://{at}/pic.png");
        let err = fetch_gated(&state, &url, true).await.unwrap_err();
        assert!(
            matches!(err, AppError::Outside { status: 429, .. }),
            "{err:?}"
        );
        // The ask reads it as too busy to tell, not as a clear no.
        assert_eq!(outcome(&err), Probe::Busy);
    }

    #[tokio::test]
    async fn an_answer_that_is_no_picture_is_a_clear_no() {
        let at = fetch_server(vec!["text"]).await;
        let dir = tempfile::TempDir::new().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let url = format!("http://{at}/pic.png");
        let err = fetch_gated(&state, &url, false).await.unwrap_err();
        assert!(matches!(err, AppError::NoPicture), "{err:?}");
        assert_eq!(outcome(&err), Probe::No);
    }

    #[tokio::test]
    async fn no_more_than_the_cap_of_pictures_go_to_google_at_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // A small local server that holds every ask a moment and counts how many stand at once.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        let standing = std::sync::Arc::new(AtomicUsize::new(0));
        let most = std::sync::Arc::new(AtomicUsize::new(0));
        tokio::spawn({
            let (standing, most) = (
                std::sync::Arc::clone(&standing),
                std::sync::Arc::clone(&most),
            );
            async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let (standing, most) = (
                        std::sync::Arc::clone(&standing),
                        std::sync::Arc::clone(&most),
                    );
                    tokio::spawn(async move {
                        let mut buf = [0; 1024];
                        let _ = stream.read(&mut buf).await;
                        let now = standing.fetch_add(1, Ordering::Relaxed) + 1;
                        most.fetch_max(now, Ordering::Relaxed);
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            png.len()
                        );
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.write_all(&png).await;
                        standing.fetch_sub(1, Ordering::Relaxed);
                    });
                }
            }
        });
        let dir = tempfile::TempDir::new().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let url = format!("http://{at}/pic.png");
        let mut asks = Vec::new();
        for _ in 0..(GOOGLE_PAR + 4) {
            let state = state.clone();
            let url = url.clone();
            asks.push(tokio::spawn(async move {
                fetch_gated(&state, &url, true).await
            }));
        }
        for ask in asks {
            ask.await.unwrap().unwrap();
        }
        assert!(
            most.load(Ordering::Relaxed) <= GOOGLE_PAR,
            "more than the cap of {GOOGLE_PAR} went at once"
        );
    }
}
