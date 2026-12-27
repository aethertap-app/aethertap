//! Sealed daily backups: the database alone, gzipped and sealed with XChaCha20-Poly1305 under a
//! key derived from a passphrase, and the restore of one onto a fresh install. The server keeps
//! the salt and the derived key, never the passphrase; older files open with the passphrase they
//! were made with.

use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use argon2::{Algorithm, Argon2, Params, Version};
use axum::Json;
use axum::body::Body;
use axum::extract::{ConnectInfo, Path as UrlPath, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chacha20poly1305::{
    Key, KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use jiff::{Timestamp, tz::TimeZone};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tokio_util::io::ReaderStream;

use crate::AppState;
use crate::auth::{self, Session};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::time::{DAY, now};

/// The eight magic bytes: the format and its version.
const MAGIC: &[u8; 8] = b"AETPBK01";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const TAG_LEN: usize = 16;
const KEY_LEN: usize = 32;
/// The Argon2id parameters of the key, written down here so that a crate update cannot change
/// them: older files would stop opening.
const KEY_MEMORY_KIB: u32 = 19_456;
const KEY_TIME_COST: u32 = 2;
const KEY_PARALLELISM: u32 = 1;
/// The length of the header before the sealed gzip: magic, salt, nonce.
const HEADER_LEN: usize = MAGIC.len() + SALT_LEN + NONCE_LEN;
/// The most a sealed backup file may be: one larger could not be restored.
pub const SEALED_CAP: u64 = 256 * 1024 * 1024;
/// The cap on a restore body: the sealed file plus room for the passphrase line.
pub const RESTORE_BODY_CAP: u64 = SEALED_CAP + 64 * 1024;
/// The most a restored database may inflate to; past it the file is refused.
const PLAIN_CAP: u64 = 2 * 1024 * 1024 * 1024;
const FILE_PREFIX: &str = "aethertap-";
const FILE_SUFFIX: &str = ".backup";
/// The date, the clock and the zone's offset in a file's name: `20260701-140000+0200`.
const STAMP: &str = "%Y%m%d-%H%M%S%z";
const KEEP_DEFAULT: i64 = 7;
const KEEP_MIN: i64 = 1;
const KEEP_MAX: i64 = 365;
const PASSPHRASE_MIN: usize = 12;
const NO_PASSPHRASE: &str = "Set a passphrase first";
/// The exact words a full disk is kept under: the screen adds its own words after them.
const NO_SPACE: &str = "No space left on the disk";
/// A wrong passphrase and a damaged file cannot be told apart, and say the same.
const WRONG: &str = "Wrong passphrase, or the file is damaged";
const NEWER: &str = "Made by a newer Aethertap. Update this one first";
const NOT_A_BACKUP: &str = "Not an Aethertap backup";
/// The tables a copy drops: sessions, devices, what an outside service answered
/// and when it was paused, live games, and the news stories with their pictures.
/// `feeds` stays: it is the owner's list, not an answer.
const DROPPED: [&str; 7] = [
    "devices",
    "sessions",
    "outside_cache",
    "source_pauses",
    "live_games",
    "story_pictures",
    "stories",
];

/// Whether a request is a restore: POST on exactly that path, the one path besides the art
/// upload allowed past the 1 MiB body cap.
pub fn is_restore(method: &Method, path: &str) -> bool {
    *method == Method::POST && path == "/api/backups/restore"
}

fn backups_dir(state: &AppState) -> PathBuf {
    state.data.join("backups")
}

/// Quotes an identifier. The only SQL built at run time quotes table and column names, which
/// come from this build's own schema in `sqlite_master`, never from the uploaded file.
fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The cipher for a sealed backup's key.
fn cipher_for(key: &[u8; KEY_LEN]) -> AppResult<XChaCha20Poly1305> {
    Ok(XChaCha20Poly1305::new(
        &Key::try_from(key.as_slice()).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// The nonce a sealed file carries.
fn nonce_for(bytes: &[u8]) -> AppResult<XNonce> {
    XNonce::try_from(bytes).map_err(|e| AppError::Internal(e.to_string()))
}

/// The file's name for a moment: the pattern with the moment in the zone, nothing else ever
/// listed, read or deleted, so no path can be walked.
fn valid_name(name: &str) -> bool {
    name_time(name).is_some()
}

/// The offset stands in the name, so the hour that comes twice in autumn gives two names.
fn stamp_name(secs: i64, zone: &TimeZone) -> String {
    let at = Timestamp::from_second(secs).unwrap_or_default();
    let stamp = at
        .to_zoned_datetime(zone.clone())
        .strftime(STAMP)
        .to_string();
    format!("{FILE_PREFIX}{stamp}{FILE_SUFFIX}")
}

/// The moment a valid name carries, in Unix seconds; `None` for any other name. A name written
/// before 0.0.3 carries no offset and is in UTC.
fn name_time(name: &str) -> Option<i64> {
    let stamp = name.strip_prefix(FILE_PREFIX)?.strip_suffix(FILE_SUFFIX)?;
    let stamp = if stamp.len() == 15 {
        format!("{stamp}+0000")
    } else {
        stamp.to_owned()
    };
    // The length and the signs first: the parser alone would take shorter numbers and spaces.
    let shaped = stamp.len() == 20
        && stamp.bytes().enumerate().all(|(i, b)| match i {
            8 => b == b'-',
            15 => matches!(b, b'+' | b'-'),
            _ => b.is_ascii_digit(),
        });
    if !shaped {
        return None;
    }
    Some(Timestamp::strptime(STAMP, &stamp).ok()?.as_second())
}

/// The key Argon2id derives from a passphrase and a salt. CPU work: it runs off the async
/// runtime, under the same two-at-once limit as passwords.
async fn derive_key(
    state: &AppState,
    passphrase: String,
    salt: Vec<u8>,
) -> AppResult<[u8; KEY_LEN]> {
    let permit = state
        .auth
        .hashing()
        .acquire_owned()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let params = Params::new(
            KEY_MEMORY_KIB,
            KEY_TIME_COST,
            KEY_PARALLELISM,
            Some(KEY_LEN),
        )
        .map_err(|e| AppError::Internal(e.to_string()))?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let mut key = [0u8; KEY_LEN];
        argon2
            .hash_password_into(passphrase.as_bytes(), &salt, &mut key)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        Ok(key)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Seals gzipped bytes: magic, a fresh random nonce, then the sealed gzip, with the magic and
/// the salt as associated data.
fn seal(gzip: &[u8], salt: &[u8], key: &[u8; KEY_LEN]) -> AppResult<Vec<u8>> {
    let mut nonce = [0u8; NONCE_LEN];
    rand::fill(&mut nonce);
    let aad = [MAGIC.as_slice(), salt].concat();
    let cipher = cipher_for(key)?;
    let sealed = cipher
        .encrypt(
            &nonce_for(&nonce)?,
            Payload {
                msg: gzip,
                aad: &aad,
            },
        )
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let mut out = Vec::with_capacity(HEADER_LEN + TAG_LEN + gzip.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// Refuses a file that does not start as a backup does.
fn check_header(sealed: &[u8]) -> AppResult<()> {
    if sealed.len() < HEADER_LEN + TAG_LEN || &sealed[..MAGIC.len()] != MAGIC {
        return Err(AppError::bad(NOT_A_BACKUP));
    }
    Ok(())
}

/// The gzip inside a sealed file whose header has been checked.
fn unseal(key: &[u8; KEY_LEN], sealed: &[u8]) -> AppResult<Vec<u8>> {
    cipher_for(key)?
        .decrypt(
            &nonce_for(&sealed[MAGIC.len() + SALT_LEN..HEADER_LEN])?,
            Payload {
                msg: &sealed[HEADER_LEN..],
                aad: &sealed[..MAGIC.len() + SALT_LEN],
            },
        )
        .map_err(|_| AppError::bad(WRONG))
}

/// Opens a sealed file with the key it was sealed under: the gzip inside, inflated, and refused
/// past [`PLAIN_CAP`]. Exported for the tests that look at what a backup carries; the server
/// itself restores through a stream to a file instead.
pub fn open_sealed(key: &[u8; KEY_LEN], sealed: &[u8]) -> AppResult<Vec<u8>> {
    check_header(sealed)?;
    let gzip = unseal(key, sealed)?;
    let mut reader = flate2::read::GzDecoder::new(std::io::Cursor::new(gzip));
    let mut out = Vec::new();
    std::io::Read::by_ref(&mut reader)
        .take(PLAIN_CAP + 1)
        .read_to_end(&mut out)
        .map_err(|_| AppError::bad(WRONG))?;
    if out.len() as u64 > PLAIN_CAP {
        return Err(AppError::bad(WRONG));
    }
    Ok(out)
}

/// The stored backup settings, once a passphrase has been set.
struct Config {
    salt: Vec<u8>,
    key: [u8; KEY_LEN],
    keep: i64,
    last_error: Option<String>,
    last_error_at: Option<i64>,
}

async fn load(db: &SqlitePool) -> AppResult<Option<Config>> {
    let row = sqlx::query!(
        r#"SELECT salt AS "salt!: Vec<u8>", key AS "key!: Vec<u8>", keep, last_error, last_error_at
           FROM backups WHERE id = 1"#
    )
    .fetch_optional(db)
    .await?;
    let Some(r) = row else { return Ok(None) };
    Ok(Some(Config {
        salt: r.salt,
        key: r.key.try_into().map_err(|v: Vec<u8>| {
            AppError::Internal(format!("the stored backup key is {} bytes", v.len()))
        })?,
        keep: r.keep,
        last_error: r.last_error,
        last_error_at: r.last_error_at,
    }))
}

/// The working folder of one run, removed on every path, failures included.
struct WorkDir(PathBuf);

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The folder a run works in, leftovers of a crashed one cleared before it starts.
fn work_dir(state: &AppState, tag: &str) -> AppResult<WorkDir> {
    let dir = backups_dir(state);
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Internal(format!("backups folder {}: {e}", dir.display())))?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| AppError::Internal(format!("backups folder {}: {e}", dir.display())))?;
    let work = dir.join(format!("work-{tag}"));
    // A leftover is cleared best effort; the create below refuses whatever is left over.
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work)
        .map_err(|e| AppError::Internal(format!("working folder {}: {e}", work.display())))?;
    std::fs::set_permissions(&work, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| AppError::Internal(format!("working folder {}: {e}", work.display())))?;
    Ok(WorkDir(work))
}

struct Entry {
    name: String,
    size: u64,
    created_at: i64,
    path: PathBuf,
}

/// The backups kept, newest first. Only names of the exact pattern are ever listed, read or
/// deleted, so no path can be walked.
fn list(state: &AppState) -> AppResult<Vec<Entry>> {
    let entries = match std::fs::read_dir(backups_dir(state)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(AppError::Internal(e.to_string())),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| AppError::Internal(e.to_string()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !valid_name(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(created_at) = name_time(&name) else {
            continue;
        };
        out.push(Entry {
            name,
            size: meta.len(),
            created_at,
            path: entry.path(),
        });
    }
    out.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(out)
}

/// Refuses a database that would unpack past the cap a restore keeps. The backup would look
/// good and the restore would then say the file is damaged, on the day it is needed.
fn past_plain_cap(plain: u64) -> AppResult<()> {
    if plain > PLAIN_CAP {
        return Err(AppError::bad("The database is too large to back up"));
    }
    Ok(())
}

/// One sealed backup now: `VACUUM INTO` a working copy so the live database is never blocked,
/// drop from the copy what must not or need not travel, `VACUUM INTO` again so no deleted row is
/// left in its free pages, gzip, seal, and write under a temporary name, sync, rename into
/// place. Only after it succeeds are the oldest past the count deleted.
async fn make(state: &AppState) -> AppResult<()> {
    let _one_at_a_time = state.backup_lock.lock().await;
    let cfg = load(&state.db)
        .await?
        .ok_or_else(|| AppError::bad(NO_PASSPHRASE))?;
    let work = work_dir(state, "backup")?;
    let copy = work.0.join("copy");
    std::fs::create_dir_all(&copy)
        .map_err(|e| AppError::Internal(format!("working folder {}: {e}", copy.display())))?;
    // The live database is never blocked: SQLite takes the whole copy in one statement.
    sqlx::query("VACUUM INTO ?1")
        .bind(copy.join(db::FILE_NAME).display().to_string())
        .execute(&state.db)
        .await?;
    let pool = db::open(&copy).await?;
    for table in DROPPED {
        // The names are this build's own, from the const above; no request shapes them.
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&pool)
            .await?;
    }
    let clean = work.0.join("clean");
    std::fs::create_dir_all(&clean)
        .map_err(|e| AppError::Internal(format!("working folder {}: {e}", clean.display())))?;
    sqlx::query("VACUUM INTO ?1")
        .bind(clean.join(db::FILE_NAME).display().to_string())
        .execute(&pool)
        .await?;
    drop(pool);
    let sealed = {
        let clean_path = clean.join(db::FILE_NAME);
        let salt = cfg.salt.clone();
        let key = cfg.key;
        // Gzipping and sealing are CPU work: off the async runtime.
        tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
            let mut input = std::io::BufReader::new(
                std::fs::File::open(&clean_path).map_err(|e| AppError::Internal(e.to_string()))?,
            );
            let mut encoder =
                flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            let plain = std::io::copy(&mut input, &mut encoder)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            past_plain_cap(plain)?;
            let gzip = encoder.finish().map_err(|e| AppError::Internal(e.to_string()))?;
            if gzip.len().saturating_add(HEADER_LEN + TAG_LEN)
                > usize::try_from(SEALED_CAP).unwrap_or(usize::MAX)
            {
                return Err(AppError::bad(
                    "This database would back up past the 256 MiB cap, so it could not be restored.",
                ));
            }
            seal(&gzip, &salt, &key)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??
    };
    // Written under a temporary name, synced, then renamed into place.
    let at = now();
    let name = stamp_name(at, crate::time::zone());
    let partial = work.0.join("final.partial");
    {
        use tokio::io::AsyncWriteExt;
        let mut file = tokio::fs::File::create(&partial)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        file.write_all(&sealed)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        file.sync_all()
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::fs::rename(&partial, backups_dir(state).join(&name))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // Only after a backup succeeds are the oldest past the count deleted. A file with a date
    // later than now, from a clock once wrong, counts for neither the newest nor the kept: it
    // is left where it is, for the owner to see and delete.
    let keep = usize::try_from(cfg.keep).unwrap_or(usize::MAX);
    for old in list(state)?
        .into_iter()
        .filter(|e| e.created_at <= at)
        .skip(keep)
    {
        tokio::fs::remove_file(&old.path)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    // The last failure is kept and answered until a backup succeeds.
    sqlx::query!("UPDATE backups SET last_error = NULL, last_error_at = NULL WHERE id = 1")
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Makes one backup, keeping the failure until one succeeds.
async fn run(state: &AppState) -> AppResult<()> {
    match make(state).await {
        Err(e) => {
            // The cause of an internal failure is written to the log once, here, so the hourly
            // check and the route both have it; the key and the passphrase never reach it.
            if let AppError::Internal(detail) = &e {
                tracing::warn!("backups: {detail}");
            }
            // The failure is kept under its stored words, which never carry the key, and a
            // failure to keep them changes nothing.
            let _ = sqlx::query!(
                "UPDATE backups SET last_error = ?, last_error_at = ? WHERE id = 1",
                kept_words(&e),
                now()
            )
            .execute(&state.db)
            .await;
            Err(e)
        }
        Ok(()) => Ok(()),
    }
}

/// The words a failure is kept under until a backup succeeds: a full disk says exactly that,
/// from an I/O error of kind `StorageFull` at any step or SQLite's own code 13, and any other
/// internal failure stays a plain "Server error", because no path or a raw system message may
/// be stored. A refusal in plain words is kept as it stands.
fn kept_words(e: &AppError) -> String {
    match e {
        AppError::Internal(detail) => {
            // The system's wording of a full disk differs from place to place; its number does
            // not: an I/O error of that kind renders its errno, and SQLite names its code 13.
            if detail.contains("(os error 28)") || detail.contains("(code: 13)") {
                NO_SPACE.to_owned()
            } else {
                "Server error".to_owned()
            }
        }
        other => other.to_string(),
    }
}

/// The hourly check: a backup is due once the newest one is older than a day, and only while a
/// passphrase is set. A failure is kept and tried again at the next check. A file with a date
/// later than now, from a clock once wrong, is no newest: it would hold the daily backup off
/// until that date comes, so it is left out of the look.
pub async fn check(state: &AppState) -> AppResult<()> {
    if load(&state.db).await?.is_none() {
        return Ok(());
    }
    let at = now();
    let due = match list(state)?.into_iter().find(|e| e.created_at <= at) {
        None => true,
        Some(newest) => at - newest.created_at >= DAY,
    };
    if due { run(state).await } else { Ok(()) }
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Failure {
    error: String,
    at: i64,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Item {
    name: String,
    size: u64,
    created_at: i64,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct View {
    /// Whether a passphrase is set; nothing is backed up until one is.
    on: bool,
    keep: i64,
    /// The last failure, until a backup succeeds.
    failed: Option<Failure>,
    /// The backups kept, newest first.
    backups: Vec<Item>,
}

async fn view_of(state: &AppState) -> AppResult<View> {
    let cfg = load(&state.db).await?;
    let backups = list(state)?
        .into_iter()
        .map(|e| Item {
            name: e.name,
            size: e.size,
            created_at: e.created_at,
        })
        .collect();
    Ok(View {
        on: cfg.is_some(),
        keep: cfg.as_ref().map_or(KEEP_DEFAULT, |c| c.keep),
        failed: cfg.and_then(|c| {
            Some(Failure {
                error: c.last_error?,
                at: c.last_error_at?,
            })
        }),
        backups,
    })
}

#[utoipa::path(get, path = "/api/backups", responses((status = OK, body = View)))]
pub async fn list_route(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<View>> {
    session.require_admin()?;
    Ok(Json(view_of(&state).await?))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct Change {
    /// The account password, asked again when a passphrase is set.
    password: Option<String>,
    /// A new passphrase; a new salt and key go with it, and older files still open with the
    /// passphrase they were made with.
    passphrase: Option<String>,
    /// How many files to keep, 1 to 365.
    keep: Option<i64>,
}

#[utoipa::path(put, path = "/api/backups", request_body = Change, responses((status = OK, body = View)))]
pub async fn change(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<Change>,
) -> AppResult<Json<View>> {
    session.require_admin()?;
    if let Some(keep) = body.keep
        && !(KEEP_MIN..=KEEP_MAX).contains(&keep)
    {
        return Err(AppError::bad(format!(
            "Keep must be {KEEP_MIN} to {KEEP_MAX}"
        )));
    }
    let Some(passphrase) = body.passphrase else {
        // The count alone, which needs no password.
        if let Some(keep) = body.keep {
            let done = sqlx::query!("UPDATE backups SET keep = ? WHERE id = 1", keep)
                .execute(&state.db)
                .await?;
            if done.rows_affected() == 0 {
                return Err(AppError::bad(NO_PASSPHRASE));
            }
        }
        return Ok(Json(view_of(&state).await?));
    };
    if passphrase.chars().count() < PASSPHRASE_MIN {
        return Err(AppError::bad(format!(
            "The passphrase must be at least {PASSPHRASE_MIN} characters"
        )));
    }
    // Setting a passphrase asks for the account password again; wrong ones never end the session.
    state
        .auth
        .confirm_password(
            &state.db,
            peer.ip(),
            session.user_id,
            body.password.unwrap_or_default(),
        )
        .await?;
    let keep = match body.keep {
        Some(keep) => keep,
        None => load(&state.db).await?.map_or(KEEP_DEFAULT, |c| c.keep),
    };
    let mut salt = [0u8; SALT_LEN];
    rand::fill(&mut salt);
    let key = derive_key(&state, passphrase, salt.to_vec()).await?;
    sqlx::query!(
        "INSERT INTO backups (id, salt, key, keep) VALUES (1, ?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, key = excluded.key, keep = excluded.keep",
        salt.to_vec(),
        key.to_vec(),
        keep
    )
    .execute(&state.db)
    .await?;
    Ok(Json(view_of(&state).await?))
}

#[utoipa::path(post, path = "/api/backups", responses((status = OK, body = View)))]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<View>> {
    session.require_admin()?;
    if load(&state.db).await?.is_none() {
        return Err(AppError::bad(NO_PASSPHRASE));
    }
    // A failure answers as the failure: the view carries it until one succeeds.
    let _ = run(&state).await;
    Ok(Json(view_of(&state).await?))
}

/// One file as a download, streamed as an export is and kept afterwards.
#[utoipa::path(get, path = "/api/backups/{name}", params(("name" = String, Path)), responses((status = OK, content_type = "application/octet-stream")))]
pub async fn download(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    UrlPath(name): UrlPath<String>,
) -> AppResult<Response> {
    session.require_admin()?;
    if !valid_name(&name) {
        return Err(AppError::NotFound);
    }
    let file = tokio::fs::File::open(backups_dir(&state).join(&name))
        .await
        .map_err(|_| AppError::NotFound)?;
    let length = file
        .metadata()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
        .len();
    let mut response = Body::from_stream(ReaderStream::new(file)).into_response();
    let h = response.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{name}\""))
            .map_err(|e| AppError::Internal(e.to_string()))?,
    );
    Ok(response)
}

#[utoipa::path(delete, path = "/api/backups/{name}", params(("name" = String, Path)), responses((status = NO_CONTENT)))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    UrlPath(name): UrlPath<String>,
) -> AppResult<StatusCode> {
    session.require_admin()?;
    if !valid_name(&name) {
        return Err(AppError::NotFound);
    }
    tokio::fs::remove_file(backups_dir(&state).join(&name))
        .await
        .map_err(|_| AppError::NotFound)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Whether a fresh install is one a restore may land on: setup not done, one user, no decks.
/// Checked before the file is read and again inside the writing transaction.
async fn fresh_install(db: &SqlitePool) -> AppResult<()> {
    let done: Option<String> = sqlx::query!("SELECT value FROM settings WHERE key = 'setup_done'")
        .fetch_optional(db)
        .await?
        .map(|r| r.value);
    let users: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!: i64" FROM users"#)
        .fetch_one(db)
        .await?;
    let decks: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!: i64" FROM decks"#)
        .fetch_one(db)
        .await?;
    refused(done.as_deref(), users, decks)
}

/// The verdict on the three facts.
fn refused(done: Option<&str>, users: i64, decks: i64) -> AppResult<()> {
    if done == Some("true") || users != 1 || decks != 0 {
        return Err(AppError::Forbidden(
            "A restore is only allowed on a fresh install: no setup, one user and no decks yet",
        ));
    }
    Ok(())
}

/// Inflates a sealed file's gzip into a new file, stopped at [`PLAIN_CAP`]. The write loop is
/// tried for corruption here as everywhere: one message covers a wrong passphrase and a damaged
/// file alike.
fn gunzip_to(gzip: Vec<u8>, path: &Path) -> AppResult<()> {
    let mut decoder = flate2::read::GzDecoder::new(std::io::Cursor::new(gzip));
    let mut out = std::fs::File::create(path).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let read = decoder.read(&mut buf).map_err(|_| AppError::bad(WRONG))?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > PLAIN_CAP {
            return Err(AppError::bad(WRONG));
        }
        out.write_all(&buf[..read])
            .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    Ok(())
}

/// Copies the rows of the restored file into the live database: a connection of its own detached
/// from the pool, foreign keys off on it, the restored file attached, one immediate transaction
/// for every table. The database file is never swapped: the pool is open.
async fn copy_into_live(state: &AppState, restored: &Path) -> AppResult<()> {
    let file = state.data.join(db::FILE_NAME);
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", file.display()))?
        .foreign_keys(false)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(5));
    // A connection of its own, detached from the pool: one private pool with a single
    // connection, so every statement below lands on that one connection.
    let conn = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await?;
    sqlx::query("ATTACH DATABASE ?1 AS restored")
        .bind(restored.join(db::FILE_NAME).display().to_string())
        .execute(&conn)
        .await?;
    let result = copy_rows(&conn).await;
    // Detach and close the connection on every path.
    let _ = sqlx::query("DETACH DATABASE restored").execute(&conn).await;
    drop(conn);
    result
}

async fn copy_rows(conn: &SqlitePool) -> AppResult<()> {
    let mut tx = crate::db::begin(conn).await?;
    // Checked again inside the writing transaction: what was true before the read may have
    // changed by the time the write lands.
    let done: Option<String> = sqlx::query!("SELECT value FROM settings WHERE key = 'setup_done'")
        .fetch_optional(&mut *tx)
        .await?
        .map(|r| r.value);
    let users: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!: i64" FROM users"#)
        .fetch_one(&mut *tx)
        .await?;
    let decks: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!: i64" FROM decks"#)
        .fetch_one(&mut *tx)
        .await?;
    if let Err(e) = refused(done.as_deref(), users, decks) {
        let _ = tx.rollback().await;
        return Err(e);
    }
    // The tables and columns come from this build's own schema in `sqlite_master`, quoted; never
    // from the uploaded file. The only SQL built at run time names them, which is safe because
    // this build created them.
    let tables: Vec<String> = sqlx::query_scalar!(
        r#"SELECT name AS "name!: String" FROM sqlite_master
           WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_sqlx_migrations'
           ORDER BY name"#
    )
    .fetch_all(&mut *tx)
    .await?;
    for table in &tables {
        let columns: Vec<String> =
            sqlx::query_scalar("SELECT name FROM pragma_table_info(?1) ORDER BY cid")
                .bind(table)
                .fetch_all(&mut *tx)
                .await?;
        let name = quote(table);
        let list = columns
            .iter()
            .map(|c| quote(c))
            .collect::<Vec<_>>()
            .join(", ");
        // The names come from this build's own schema in sqlite_master, quoted above.
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM main.{name}")))
            .execute(&mut *tx)
            .await?;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO main.{name} ({list}) SELECT {list} FROM restored.{name}"
        )))
        .execute(&mut *tx)
        .await?;
    }
    // The autoincrement counters too, when both sides keep one. The two schemas are this
    // connection's own and the attachment's; no request names them.
    let on_restored: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM restored.sqlite_master WHERE name = 'sqlite_sequence'",
    )
    .fetch_one(&mut *tx)
    .await?;
    let on_live: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM main.sqlite_master WHERE name = 'sqlite_sequence'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if on_restored > 0 && on_live > 0 {
        sqlx::query("DELETE FROM main.sqlite_sequence")
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO main.sqlite_sequence (name, seq) SELECT name, seq FROM restored.sqlite_sequence",
        )
        .execute(&mut *tx)
        .await?;
    }
    // No session survives: the copy carries none. The last failure does not travel either.
    sqlx::query!("UPDATE backups SET last_error = NULL, last_error_at = NULL WHERE id = 1")
        .execute(&mut *tx)
        .await?;
    // Setup is done afterwards: the restored install has been running all along.
    sqlx::query!(
        "INSERT INTO settings (key, value) VALUES ('setup_done', 'true')
         ON CONFLICT (key) DO UPDATE SET value = 'true'"
    )
    .execute(&mut *tx)
    .await?;
    // Every foreign key must hold after the copy.
    let broken: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&mut *tx)
        .await?;
    if broken > 0 {
        let _ = tx.rollback().await;
        return Err(AppError::Internal(
            "the restored rows do not hold together; nothing was changed".into(),
        ));
    }
    tx.commit().await?;
    Ok(())
}

/// Restores a sealed file onto a fresh install: the passphrase as one line of JSON, a newline,
/// then the file's bytes, so that no proxy logs it. All or nothing: any failure leaves the
/// install exactly as it was.
#[utoipa::path(post, path = "/api/backups/restore", responses((status = NO_CONTENT)))]
pub async fn restore(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::Extension(session): axum::Extension<Session>,
    body: Body,
) -> AppResult<Response> {
    session.require_admin()?;
    fresh_install(&state.db).await?;
    let _one_at_a_time = state.backup_lock.lock().await;
    let bytes = axum::body::to_bytes(
        body,
        usize::try_from(RESTORE_BODY_CAP).unwrap_or(usize::MAX),
    )
    .await
    .map_err(|_| AppError::bad("Too large"))?;
    let Some(line) = bytes.iter().position(|b| *b == b'\n') else {
        return Err(AppError::bad(WRONG));
    };
    let Ok(passphrase) = serde_json::from_slice::<String>(&bytes[..line]) else {
        return Err(AppError::bad(WRONG));
    };
    let sealed = &bytes[line + 1..];
    check_header(sealed)?;
    // The key comes from the passphrase and the salt in the file, so older files open with the
    // passphrase they were made with.
    let salt = sealed[MAGIC.len()..MAGIC.len() + SALT_LEN].to_vec();
    let key = derive_key(&state, passphrase, salt).await?;
    let gzip = unseal(&key, sealed)?;
    let work = work_dir(&state, "restore")?;
    let restored = work.0.join(db::FILE_NAME);
    // Inflating writes up to 2 GiB to disk: off the async runtime.
    let path = restored.clone();
    tokio::task::spawn_blocking(move || gunzip_to(gzip, &path))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    // A file made by a newer Aethertap carries a migration version this build does not know.
    let known: i64 = sqlx::migrate!("./migrations")
        .iter()
        .map(|m| m.version)
        .max()
        .unwrap_or(0);
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", restored.display()))?
        .foreign_keys(false)
        .busy_timeout(Duration::from_secs(5));
    let probe = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|_| AppError::bad(WRONG))?;
    let newest: Option<i64> = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
        .fetch_one(&probe)
        .await
        .map_err(|_| AppError::bad(WRONG))?;
    drop(probe);
    if newest.unwrap_or(0) > known {
        return Err(AppError::bad(NEWER));
    }
    // The working copy is brought to this schema with the same migrations; a file this build
    // cannot take is a damaged file as far as the answer goes.
    let pool = db::open(&work.0).await.map_err(|_| AppError::bad(WRONG))?;
    drop(pool);
    copy_into_live(&state, &work.0).await?;
    // No session survives, so the cookie is cleared as a sign out clears it.
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, auth::cleared_session_cookie(&headers))],
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A moment in UTC seconds; the zones are handed in, never set in the environment.
    fn moment(year: i16, month: i8, day: i8, hour: i8, minute: i8) -> i64 {
        jiff::civil::datetime(year, month, day, hour, minute, 0, 0)
            .to_zoned_datetime(TimeZone::UTC)
            .unwrap()
            .timestamp()
            .as_second()
    }

    #[test]
    fn names_round_trip_and_nothing_else_passes() {
        let utc = TimeZone::UTC;
        for secs in [0, 1_765_926_000, i64::from(u32::MAX), 86_401] {
            let name = stamp_name(secs, &utc);
            assert_eq!(name_time(&name), Some(secs), "{name}");
            assert!(valid_name(&name));
        }
        assert_eq!(
            stamp_name(0, &utc),
            "aethertap-19700101-000000+0000.backup",
            "the epoch is a midnight, in the zone it is stamped in"
        );
        // A leap day, and the year it belongs to.
        let name = stamp_name(moment(2024, 2, 29, 12, 0), &utc);
        assert_eq!(name, "aethertap-20240229-120000+0000.backup");
        for bad in [
            "",
            "notes.txt",
            "../secret",
            "aethertap-20260101-000000",
            "aethertap-20260101-000000.txt",
            "aethertap-20261301-000000.backup",
            "aethertap-20260101-240000.backup",
            "aethertap-202601-000000.backup",
            "aethertap-20260101-000000.backup.backup",
            "Aethertap-20260101-000000.backup",
            "aethertap-20260101-000000+0199.backup",
            "aethertap-20260101-000000 0100.backup",
            "aethertap-20260230-000000+0000.backup",
            "aethertap-2026011-0000000+0000.backup",
        ] {
            assert!(!valid_name(bad), "{bad}");
            assert_eq!(name_time(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_backup_name_is_the_zone_s_own_and_back() {
        let rome = TimeZone::get("Europe/Rome").unwrap();
        // Summer and winter in Rome.
        let summer = moment(2026, 7, 1, 12, 0);
        assert_eq!(
            stamp_name(summer, &rome),
            "aethertap-20260701-140000+0200.backup"
        );
        assert_eq!(
            name_time("aethertap-20260701-140000+0200.backup"),
            Some(summer)
        );
        let winter = moment(2026, 1, 15, 12, 0);
        assert_eq!(
            stamp_name(winter, &rome),
            "aethertap-20260115-130000+0100.backup"
        );
        assert_eq!(
            name_time("aethertap-20260115-130000+0100.backup"),
            Some(winter)
        );
        // The hour that comes twice in autumn: the same wall clock, two moments, two names, so
        // a second backup does not write over the first.
        let first = moment(2026, 10, 25, 0, 30);
        let second = moment(2026, 10, 25, 1, 30);
        let first_name = stamp_name(first, &rome);
        let second_name = stamp_name(second, &rome);
        assert_ne!(first_name, second_name);
        assert_eq!(first_name, "aethertap-20261025-023000+0200.backup");
        assert_eq!(second_name, "aethertap-20261025-023000+0100.backup");
        assert_eq!(name_time(&first_name), Some(first));
        assert_eq!(name_time(&second_name), Some(second));
        // A name of 0.0.1 carries no offset and is in UTC, whatever the server's zone is now.
        assert_eq!(name_time("aethertap-20260115-120000.backup"), Some(winter));
    }

    #[test]
    fn a_sealed_file_opens_with_its_key_alone() {
        let key = [7u8; KEY_LEN];
        let salt: [u8; SALT_LEN] = rand::random();
        let plain = b"the database, as it lies";
        // A sealed file carries gzip, so the test gzips as the server does.
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, plain).unwrap();
        let gzip = encoder.finish().unwrap();
        let sealed = seal(&gzip, &salt, &key).unwrap();
        assert_eq!(&sealed[..MAGIC.len()], MAGIC);
        assert_eq!(sealed.len(), HEADER_LEN + TAG_LEN + gzip.len());
        assert_eq!(open_sealed(&key, &sealed).unwrap(), plain);
        // A wrong key, a flipped byte and a cut file all say the same one thing.
        let wrong = [8u8; KEY_LEN];
        assert!(matches!(
            open_sealed(&wrong, &sealed),
            Err(AppError::BadRequest(_))
        ));
        let mut flipped = sealed.clone();
        let last = flipped.len() - 1;
        flipped[last] ^= 1;
        assert!(matches!(
            open_sealed(&key, &flipped),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            open_sealed(&key, &sealed[..sealed.len() / 2]),
            Err(AppError::BadRequest(_))
        ));
        // A file that is not one at all says the other thing.
        assert!(matches!(
            open_sealed(&key, b"just bytes"),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn only_the_restore_route_passes_the_big_cap() {
        assert!(is_restore(&Method::POST, "/api/backups/restore"));
        assert!(!is_restore(&Method::PUT, "/api/backups/restore"));
        assert!(!is_restore(&Method::POST, "/api/backups"));
        assert!(!is_restore(&Method::GET, "/api/backups/restore"));
    }

    #[test]
    fn a_full_disk_is_named_and_anything_else_stays_the_plain_words() {
        // An I/O error of kind StorageFull, from any step of the run.
        let full = std::io::Error::from_raw_os_error(28);
        assert_eq!(full.kind(), std::io::ErrorKind::StorageFull);
        assert_eq!(
            kept_words(&AppError::Internal(full.to_string())),
            "No space left on the disk"
        );
        // SQLite's own "database or disk is full", primary code 13, from VACUUM INTO or the
        // copy's deletes: the detail is what the database error renders as.
        let sql = "error returned from database: (code: 13) database or disk is full";
        assert_eq!(
            kept_words(&AppError::Internal(sql.to_owned())),
            "No space left on the disk"
        );
        // Another I/O error, and any other internal failure: the plain words, never a path or
        // a raw system message.
        let other = std::io::Error::from_raw_os_error(2);
        assert_eq!(
            kept_words(&AppError::Internal(other.to_string())),
            "Server error"
        );
        assert_eq!(
            kept_words(&AppError::Internal(
                "working folder /data/backups/work-backup: File exists (os error 17)".to_owned()
            )),
            "Server error"
        );
        // A refusal in plain words is kept as it stands.
        let refused = AppError::bad(
            "This database would back up past the 256 MiB cap, so it could not be restored.",
        );
        assert_eq!(kept_words(&refused), refused.to_string());
        assert_ne!(kept_words(&refused), "Server error");
    }

    #[test]
    fn a_database_past_the_restore_cap_is_refused_at_making() {
        // The restore refuses a database above the cap once unpacked; the backup refuses it
        // too, in plain words, rather than sealing a file the restore then says is damaged.
        assert!(past_plain_cap(PLAIN_CAP).is_ok());
        let err = past_plain_cap(PLAIN_CAP + 1).unwrap_err();
        assert_eq!(err.to_string(), "The database is too large to back up");
        // The refusal is kept as it stands, never as a server error.
        assert_eq!(kept_words(&err), "The database is too large to back up");
    }
}
