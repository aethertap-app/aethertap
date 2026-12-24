//! The image proxy. The browser never fetches art from a third party: it asks `/img/...`, and
//! Aethertap fetches from the hosts listed here only, keeping each image on disk.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use axum::body::Body;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::outside::{ANSWER_CAP, Unread, read_capped};
use crate::time;

/// Full size MPC Autofill art, for exports.
pub fn mpc_full(id: &str) -> String {
    format!("https://lh3.googleusercontent.com/d/{id}=s0")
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
        // A Google Drive file id; lh3 serves it with CORS and without the download page.
        "mpc" if safe(rest, &['-', '_']) => {
            let size =
                q.w.map_or_else(|| "s0".to_owned(), |w| format!("w{}", w.clamp(64, 2400)));
            Some(format!("https://lh3.googleusercontent.com/d/{rest}={size}"))
        }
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
pub(crate) fn cache_path(dir: &Path, url: &str) -> PathBuf {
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
        touch(&file);
        return Ok(bytes);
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
        touch(&file);
        return Ok(bytes);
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

async fn fetch(state: &AppState, url: &str) -> AppResult<Vec<u8>> {
    let mut response =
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
            })?;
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
        return Err(AppError::Outside {
            service: "Image host",
            status: 0,
            detail: "not an image".into(),
        });
    }
    Ok(bytes)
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
}
