//! The users of one instance: their passwords, the one-time passwords, sessions and the sign in
//! throttle.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::{Argon2, Params};
use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tokio::sync::Semaphore;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::identity::SESSION_COOKIE;
use crate::time::{DAY, now};
use crate::users;

const PASSWORD_MIN: usize = 12;
const PASSWORD_MAX: usize = 1024;
/// Given to zxcvbn as the user's own words, beside their username, so a password built on the
/// app's name reads as guessable.
const APP_WORD: &str = "aethertap";
/// The zxcvbn score a chosen password must reach: the maximum.
const STRENGTH_MIN_SCORE: u8 = 4;
/// At most this many passwords are hashed at once, so a burst cannot exhaust memory.
const HASHING_AT_ONCE: usize = 2;
pub(crate) const SESSION_LIFE: i64 = 30 * DAY;
const SESSION_MAX_LIFE: i64 = 90 * DAY;
const SESSION_REFRESH_EVERY: i64 = DAY;
const FREE_ATTEMPTS: u32 = 5;
const MAX_WAIT: Duration = Duration::from_mins(15);
const ONE_TIME_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
const ONE_TIME_LENGTH: usize = 20;
/// An unknown username and a wrong password read the same, so neither tells which names exist.
const WRONG_PASSWORD: &str = "Wrong username or password";
/// The hash a sign in for an unknown username is checked against, so a wrong name and a wrong
/// password cost the same time. Real Argon2id at the default parameters; it matches no password.
const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$BALAvCL10zkSUVZ7RbulYQ$dHTceI7j0Dd9K7ViU5yyuZFoizZpOGRbB37zGIEtOdI";

/// The address an attempt is counted under. A home or a server is handed a whole IPv6 /64, so those
/// count as one address: counted apart, one attacker would have more than they could ever use up.
pub(crate) fn counted_as(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6((u128::from(v6) >> 64 << 64).into()),
        v4 @ IpAddr::V4(_) => v4,
    }
}

type StrikeKey = (IpAddr, Option<String>);

/// What an attempt is counted under: the address alone, and the address with the account it names,
/// whatever the name's case, as the sign in matches it. A name is cut short, so a huge one costs
/// no memory.
fn strike_keys(ip: IpAddr, username: Option<&str>) -> Vec<StrikeKey> {
    let ip = counted_as(ip);
    let mut keys = vec![(ip, None)];
    if let Some(name) = username {
        let name = name.chars().take(64).collect::<String>();
        keys.push((ip, Some(name.to_ascii_lowercase())));
    }
    keys
}

#[derive(Clone)]
pub struct Auth {
    hashing: Arc<Semaphore>,
    throttle: Arc<Mutex<HashMap<StrikeKey, Strikes>>>,
}

struct Strikes {
    failures: u32,
    blocked_until: Instant,
}

impl Default for Auth {
    fn default() -> Self {
        Self {
            hashing: Arc::new(Semaphore::new(HASHING_AT_ONCE)),
            throttle: Arc::default(),
        }
    }
}

impl Auth {
    /// Counts an attempt before its password is checked, under the client address and, when the
    /// attempt names an account, under that address and account together. The second count is why
    /// signing in to one account does not free the guesses spent on another; counting an account
    /// on its own would let a stranger lock its owner out. The throttle lives in memory in this
    /// one process and is lost on restart; lift it to the database if Aethertap ever runs as more
    /// than one process.
    pub(crate) fn admit(&self, ip: IpAddr, username: Option<&str>) -> AppResult<()> {
        let mut map = self
            .throttle
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        if map.len() > 10_000 {
            map.retain(|_, s| s.blocked_until > now);
        }
        let keys = strike_keys(ip, username);
        let blocked = keys
            .iter()
            .filter_map(|key| map.get(key))
            .map(|s| s.blocked_until)
            .max();
        if let Some(until) = blocked
            && until > now
        {
            return Err(AppError::TooMany {
                retry_after_secs: (until - now).as_secs().max(1),
            });
        }
        for key in keys {
            let strikes = map.entry(key).or_insert(Strikes {
                failures: 0,
                blocked_until: now,
            });
            strikes.failures += 1;
            if strikes.failures > FREE_ATTEMPTS {
                let doublings = (strikes.failures - FREE_ATTEMPTS - 1).min(20);
                let wait = Duration::from_secs(1u64 << doublings).min(MAX_WAIT);
                strikes.blocked_until = now + wait;
            }
        }
        Ok(())
    }

    /// Forgets the attempts of an address and of the one account that just proved itself.
    pub(crate) fn clear(&self, ip: IpAddr, username: Option<&str>) {
        let mut map = self
            .throttle
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for key in strike_keys(ip, username) {
            map.remove(&key);
        }
    }

    /// Confirms a password again on a route already behind a session, for anything that changes
    /// how the app is entered: the attempt is counted by the throttle first, then the password
    /// checked, and a wrong one is refused without ending the session.
    pub(crate) async fn confirm_password(
        &self,
        db: &SqlitePool,
        ip: IpAddr,
        user_id: i64,
        password: String,
    ) -> AppResult<()> {
        let row = sqlx::query!(
            "SELECT username, password_hash FROM users WHERE id = ?",
            user_id
        )
        .fetch_optional(db)
        .await?
        .ok_or(AppError::Unauthorized)?;
        self.admit(ip, Some(&row.username))?;
        let (ok, _) = self.verify(password, row.password_hash).await?;
        if !ok {
            return Err(AppError::Forbidden("Wrong password"));
        }
        self.clear(ip, Some(&row.username));
        Ok(())
    }

    pub(crate) async fn hash(&self, password: String) -> AppResult<String> {
        let _permit = self
            .hashing
            .acquire()
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        tokio::task::spawn_blocking(move || {
            let hash: PasswordHash = Argon2::default()
                .hash_password(password.as_bytes())
                .map_err(|e| AppError::Internal(e.to_string()))?;
            Ok(hash.to_string())
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
    }

    /// The semaphore password hashing runs under, so other CPU-heavy derivation, such as a
    /// backup's key, keeps to the same two-at-once limit.
    pub(crate) fn hashing(&self) -> Arc<Semaphore> {
        self.hashing.clone()
    }

    /// Whether the password matches, and whether its hash uses older parameters.
    async fn verify(&self, password: String, stored: String) -> AppResult<(bool, bool)> {
        let _permit = self
            .hashing
            .acquire()
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        tokio::task::spawn_blocking(move || {
            let parsed =
                PasswordHash::new(&stored).map_err(|e| AppError::Internal(e.to_string()))?;
            let ok = Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok();
            let current = parsed.algorithm.as_str() == "argon2id"
                && Params::try_from(&parsed).is_ok_and(|p| p == Params::default());
            Ok((ok, !current))
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
    }
}

/// The verdict on a candidate password: its zxcvbn score and, in plain words, everything wrong
/// with it. Empty problems means the server would take it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Strength {
    /// 0 to 4, as zxcvbn scores it.
    score: u8,
    problems: Vec<String>,
}

/// Judges a candidate away from the async runtime: zxcvbn is CPU work. The crate scores only the
/// first 100 characters of its input, so a very long candidate costs no more time than a short
/// one; the length and special-character rules still see all of it.
async fn judge(candidate: String, username: String) -> AppResult<Strength> {
    tokio::task::spawn_blocking(move || {
        let mut problems = Vec::new();
        let n = candidate.chars().count();
        if n < PASSWORD_MIN {
            problems.push(format!("Use at least {PASSWORD_MIN} characters"));
        }
        if n > PASSWORD_MAX {
            problems.push(format!("Use at most {PASSWORD_MAX} characters"));
        }
        if !candidate.chars().any(|c| !c.is_alphanumeric()) {
            problems.push("Add a symbol or a space, such as ! or ?".to_owned());
        }
        let report = zxcvbn::zxcvbn(&candidate, &[username.as_str(), APP_WORD]);
        let score = report.score() as u8;
        if score < STRENGTH_MIN_SCORE {
            // zxcvbn's own warning names the shape it found, when it has one.
            let why = report
                .feedback()
                .and_then(zxcvbn::feedback::Feedback::warning)
                .map_or_else(
                    || "Too easy to guess.".to_owned(),
                    |w| w.to_string(),
                );
            let lower = candidate.to_lowercase();
            let uses_own_words = lower.contains(APP_WORD)
                || (username.chars().count() >= 3 && lower.contains(&username.to_lowercase()));
            let advice = if uses_own_words {
                "Do not use your username or the word aethertap. Add another word or two; uncommon words are better."
            } else {
                "Add another word or two; uncommon words are better."
            };
            problems.push(format!("{why} {advice}"));
        }
        Ok(Strength { score, problems })
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

pub(crate) fn one_time_password() -> String {
    let mut bytes = [0u8; ONE_TIME_LENGTH];
    rand::fill(&mut bytes);
    bytes
        .iter()
        .map(|b| char::from(ONE_TIME_ALPHABET[usize::from(*b) % ONE_TIME_ALPHABET.len()]))
        .collect()
}

pub(crate) fn token_hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// Ends every session of a user; their device rows go with them, by CASCADE on the session's
/// token.
pub(crate) async fn end_sessions(db: &mut sqlx::SqliteConnection, user_id: i64) -> AppResult<()> {
    sqlx::query!("DELETE FROM sessions WHERE user_id = ?", user_id)
        .execute(&mut *db)
        .await?;
    Ok(())
}

/// Deletes sessions past their expiry, with the very rule a sign in check uses: a session lives
/// while its `expires_at` is still ahead. Live sessions and sign-ins still within their life,
/// two factor held ones among them, are left.
pub async fn expire_sessions(db: &SqlitePool) -> AppResult<u64> {
    let done = sqlx::query!("DELETE FROM sessions WHERE expires_at <= ?", now())
        .execute(db)
        .await?;
    Ok(done.rows_affected())
}

/// Prints the one-time password to the container log, outside the Logs page and its buffer.
fn announce(username: &str, password: &str) {
    println!("Username: {username}");
    println!("One-time password: {password}");
    println!("Sign in with it to set your own password.");
}

/// On a fresh install, and on every start until a real password is set, makes a new one-time
/// password for the admin and prints it. Never touches any other user.
pub async fn ensure_account(db: &SqlitePool, auth: &Auth) -> AppResult<()> {
    let row = sqlx::query!(r#"SELECT must_change AS "must_change: bool" FROM users WHERE id = 1"#)
        .fetch_optional(db)
        .await?;
    if row.is_some_and(|r| !r.must_change) {
        return Ok(());
    }
    reset(db, auth).await
}

/// Resets the admin: a new one-time password, `must_change` set, and the admin's sessions dropped.
/// Other users and their sessions are untouched.
pub async fn reset(db: &SqlitePool, auth: &Auth) -> AppResult<()> {
    let password = one_time_password();
    let hash = auth.hash(password.clone()).await?;
    let at = now();
    let mut tx = crate::db::begin(db).await?;
    // The first account is always the Admin: the write claims role 1 on every start. It keeps
    // its name whatever that is now; a fresh install, with no first account yet, is named admin.
    let existing: Option<String> = sqlx::query_scalar!("SELECT username FROM users WHERE id = 1")
        .fetch_optional(&mut *tx)
        .await?;
    let username = if let Some(username) = existing {
        sqlx::query!(
            "UPDATE users SET password_hash = ?, must_change = 1, role_id = 1 WHERE id = 1",
            hash
        )
        .execute(&mut *tx)
        .await?;
        username
    } else {
        sqlx::query!(
            "INSERT INTO users (id, username, password_hash, must_change, role_id, created_at)
             VALUES (1, 'admin', ?, 1, 1, ?)",
            hash,
            at
        )
        .execute(&mut *tx)
        .await?;
        "admin".to_owned()
    };
    end_sessions(&mut tx, 1).await?;
    sqlx::query!("DELETE FROM passkeys WHERE user_id = 1")
        .execute(&mut *tx)
        .await?;
    sqlx::query!(
        "UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = 1"
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    announce(&username, &password);
    Ok(())
}

/// What a session still owes before the app opens to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    None,
    /// The one-time password is in use: a real one comes first.
    Password,
    /// Two factor is required here and the user has none yet.
    Totp,
}

#[derive(Clone, Debug)]
pub struct Session {
    pub token_hash: String,
    pub user_id: i64,
    pub hold: Hold,
    /// Whether the user's role is the Admin role (id 1); nothing else makes an admin.
    pub is_admin: bool,
}

impl Session {
    /// Refuses anything but the admin's: the setup in Settings, users, feeds and backups are the
    /// admin's to change. Presets belong to their makers, so they do not go through here.
    pub fn require_admin(&self) -> AppResult<()> {
        if self.is_admin {
            Ok(())
        } else {
            Err(AppError::Forbidden("Only the admin can change this"))
        }
    }
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == SESSION_COOKIE)
        .map(|(_, value)| value.to_owned())
}

pub(crate) fn is_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("https"))
}

fn session_cookie(token: &str, max_age: i64, https: bool) -> HeaderValue {
    let secure = if https { "; Secure" } else { "" };
    let value = format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"
    );
    HeaderValue::from_str(&value).unwrap_or_else(|_| HeaderValue::from_static(""))
}

fn clear_cookie(https: bool) -> HeaderValue {
    session_cookie("", 0, https)
}

/// The cookie that ends a signed-in session, for a route that answers nothing else, such as a
/// restore: no session survives one.
pub(crate) fn cleared_session_cookie(headers: &HeaderMap) -> HeaderValue {
    clear_cookie(is_https(headers))
}

/// The session the request's cookie names, pushed back at most once a day as it is used.
/// Returns the cookie to send back when it was pushed back.
pub async fn current_session(
    db: &SqlitePool,
    headers: &HeaderMap,
) -> AppResult<Option<(Session, Option<HeaderValue>)>> {
    let Some(token) = cookie_token(headers) else {
        return Ok(None);
    };
    let hash = token_hash(&token);
    let at = now();
    let row = sqlx::query!(
        r#"SELECT s.created_at, s.refreshed_at, s.expires_at, s.user_id,
                  u.must_change AS "must_change: bool",
                  u.role_id = 1 AS "is_admin: bool",
                  (s.totp_due = 1 AND u.totp_secret IS NULL AND EXISTS (
                      SELECT 1 FROM settings WHERE key = 'require_totp' AND value = 'true'
                  )) AS "must_set_totp: bool"
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > ?"#,
        hash,
        at
    )
    .fetch_optional(db)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let mut cookie = None;
    if at - row.refreshed_at >= SESSION_REFRESH_EVERY {
        let expires = (at + SESSION_LIFE).min(row.created_at + SESSION_MAX_LIFE);
        sqlx::query!(
            "UPDATE sessions SET refreshed_at = ?, expires_at = ? WHERE token_hash = ?",
            at,
            expires,
            hash
        )
        .execute(db)
        .await?;
        cookie = Some(session_cookie(&token, expires - at, is_https(headers)));
    }
    Ok(Some((
        Session {
            token_hash: hash,
            user_id: row.user_id,
            hold: if row.must_change {
                Hold::Password
            } else if row.must_set_totp {
                Hold::Totp
            } else {
                Hold::None
            },
            is_admin: row.is_admin,
        },
        cookie,
    )))
}

/// The name a sign in gives its device, trimmed, at most this many characters.
const DEVICE_NAME_MAX: usize = 60;

/// Starts a session for a user who has just signed in, held for two factor when this server
/// requires it and they have none. `device` is the name the sign in gave its device, if it gave
/// one: its row is written in the same transaction as the session, and a name that is empty once
/// trimmed writes none. A long name is cut to the cap; neither a long nor an empty name refuses
/// the sign in.
pub(crate) async fn start_session(
    db: &SqlitePool,
    user_id: i64,
    headers: &HeaderMap,
    device: Option<String>,
) -> AppResult<(HeaderValue, Hold)> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let token = hex::encode(bytes);
    let hash = token_hash(&token);
    let at = now();
    let expires = at + SESSION_LIFE;
    let name = device
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.chars().take(DEVICE_NAME_MAX).collect::<String>());
    let mut tx = crate::db::begin(db).await?;
    let totp_due = sqlx::query_scalar!(
        r#"INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at, totp_due)
           SELECT ?, u.id, ?, ?, ?, u.totp_secret IS NULL AND EXISTS (
                      SELECT 1 FROM settings WHERE key = 'require_totp' AND value = 'true'
                  )
             FROM users u WHERE u.id = ?
           RETURNING totp_due AS "totp_due: bool""#,
        hash,
        at,
        at,
        expires,
        user_id
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Unauthorized)?;
    if let Some(name) = name {
        sqlx::query!(
            "INSERT INTO devices (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)",
            user_id,
            name,
            &hash,
            at
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok((
        session_cookie(&token, SESSION_LIFE, is_https(headers)),
        if totp_due { Hold::Totp } else { Hold::None },
    ))
}

/// The sign-in outcome. It is grouped so `Me` does not hold four booleans; `#[serde(flatten)]`
/// keeps its two fields flat in the JSON the interface reads.
#[derive(Serialize, utoipa::ToSchema)]
struct Status {
    /// Whether a session started.
    signed_in: bool,
    /// The password was right but a two factor code is still wanted; true only from sign in.
    needs_code: bool,
}

impl Status {
    const OUT: Self = Self {
        signed_in: false,
        needs_code: false,
    };
    const IN: Self = Self {
        signed_in: true,
        needs_code: false,
    };
    const NEEDS_CODE: Self = Self {
        signed_in: false,
        needs_code: true,
    };
}

/// How the interface looks for one account: dark, light, or the device's own. The server keeps
/// each account's choice and answers it in every Me.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    Dark,
    Light,
    Device,
}

impl Look {
    /// The word the column keeps.
    fn as_str(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
            Self::Device => "device",
        }
    }
}

/// Reads the stored word back. The column's check keeps the set whole, so an unknown word is a
/// server fault, not a bad request.
pub(crate) fn stored_look(look: &str) -> AppResult<Look> {
    match look {
        "dark" => Ok(Look::Dark),
        "light" => Ok(Look::Light),
        "device" => Ok(Look::Device),
        other => Err(AppError::Internal(format!("unknown look: {other}"))),
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Me {
    #[serde(flatten)]
    status: Status,
    #[serde(flatten)]
    pending: Pending,
    /// The signed in user's name; none when signed out.
    username: Option<String>,
    is_admin: bool,
    /// How the interface looks for this account; none when signed out.
    look: Option<Look>,
}

/// What the signed in user still has to answer before the app opens. Grouped so `Me` does not
/// hold them all; `#[serde(flatten)]` keeps its fields flat in the JSON the interface
/// reads.
#[derive(Serialize, utoipa::ToSchema)]
struct Pending {
    /// The password is still the one-time password; a real one has not been set.
    must_change_password: bool,
    /// True while the first account has not yet confirmed its name; only that account, and only
    /// once: the interface then asks it to keep its name or pick another.
    must_choose_name: bool,
    /// Two factor is required on this server and the user has none: the app opens once it is on.
    must_set_totp: bool,
}

fn signed_out_me() -> Me {
    Me {
        status: Status::OUT,
        pending: Pending {
            must_change_password: false,
            must_choose_name: false,
            must_set_totp: false,
        },
        username: None,
        is_admin: false,
        look: None,
    }
}

/// The Me a fully signed in session reports, for a sign-in that is not the password route's.
pub(crate) fn signed_in(
    username: String,
    is_admin: bool,
    must_choose_name: bool,
    look: Look,
    hold: Hold,
) -> Me {
    Me {
        status: Status::IN,
        pending: Pending {
            must_change_password: false,
            must_choose_name,
            must_set_totp: hold == Hold::Totp,
        },
        username: Some(username),
        is_admin,
        look: Some(look),
    }
}

fn with_cookie(body: Me, cookie: HeaderValue) -> Response {
    let mut response = Json(body).into_response();
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    response
}

/// Who is signed in. Open, so the interface can decide whether to show sign in.
#[utoipa::path(get, path = "/api/auth/me", responses((status = OK, body = Me)))]
pub async fn me(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Response> {
    let me = match current_session(&state.db, &headers).await? {
        Some((s, cookie)) => {
            let row = sqlx::query!(
                r#"SELECT username, look, (id = 1 AND name_confirmed = 0) AS "must_choose_name: bool"
                   FROM users WHERE id = ?"#,
                s.user_id
            )
            .fetch_optional(&state.db)
            .await?;
            let must_choose_name = row.as_ref().is_some_and(|r| r.must_choose_name);
            let look = row.as_ref().map(|r| stored_look(&r.look)).transpose()?;
            let body = Me {
                status: Status::IN,
                pending: Pending {
                    must_change_password: s.hold == Hold::Password,
                    must_choose_name,
                    must_set_totp: s.hold == Hold::Totp,
                },
                username: row.map(|r| r.username),
                is_admin: s.is_admin,
                look,
            };
            return Ok(match cookie {
                Some(c) => with_cookie(body, c),
                None => Json(body).into_response(),
            });
        }
        None => signed_out_me(),
    };
    Ok(Json(me).into_response())
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct SignIn {
    username: String,
    password: String,
    /// The two factor code; only asked when the user has two factor on.
    code: Option<String>,
    /// The name the Android app gives the device, so Settings lists it; a browser sends none.
    #[serde(default)]
    device: Option<String>,
}

#[utoipa::path(post, path = "/api/auth/sign-in", request_body = SignIn, responses((status = OK, body = Me)))]
pub async fn sign_in(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<SignIn>,
) -> AppResult<Response> {
    let ip = peer.ip();
    state.auth.admit(ip, Some(&body.username))?;
    if body.password.chars().count() > PASSWORD_MAX {
        return Err(AppError::SignInRefused(WRONG_PASSWORD));
    }
    // The NOCASE collation matches the username whatever its case. An unknown name is checked
    // against the dummy hash so it costs the same time and gives the same answer as a bad password.
    let row = sqlx::query!(
        r#"SELECT u.id, u.username, u.password_hash, u.look, u.must_change AS "must_change: bool",
                  u.totp_secret,
                  u.role_id = 1 AS "is_admin: bool",
                  (u.id = 1 AND u.name_confirmed = 0) AS "must_choose_name: bool"
           FROM users u
           WHERE u.username = ?"#,
        body.username
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(row) = row else {
        state
            .auth
            .verify(body.password, DUMMY_HASH.to_owned())
            .await?;
        return Err(AppError::SignInRefused(WRONG_PASSWORD));
    };
    let (ok, outdated) = state
        .auth
        .verify(body.password.clone(), row.password_hash)
        .await?;
    if !ok {
        return Err(AppError::SignInRefused(WRONG_PASSWORD));
    }
    // Two factor: the password alone signs in no one. A missing code asks for one, which
    // already tells the password was right, so a wrong or spent code is named as one. Only a code this call spent signs in, and the
    // throttle is cleared only on a full sign in.
    if let Some(secret) = row.totp_secret {
        let Some(code) = body
            .code
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty())
        else {
            let look = stored_look(&row.look)?;
            return Ok(Json(Me {
                status: Status::NEEDS_CODE,
                pending: Pending {
                    must_change_password: row.must_change,
                    must_choose_name: row.must_choose_name,
                    must_set_totp: false,
                },
                username: Some(row.username),
                is_admin: row.is_admin,
                look: Some(look),
            })
            .into_response());
        };
        if !crate::totp::verify_and_spend(&state.db, row.id, &secret, code).await? {
            return Err(AppError::SignInRefused("Wrong code"));
        }
    }
    state.auth.clear(ip, Some(&row.username));
    if outdated && !row.must_change {
        let hash = state.auth.hash(body.password).await?;
        sqlx::query!(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            hash,
            row.id
        )
        .execute(&state.db)
        .await?;
    }
    let (cookie, hold) = start_session(&state.db, row.id, &headers, body.device).await?;
    let look = stored_look(&row.look)?;
    Ok(with_cookie(
        Me {
            status: Status::IN,
            pending: Pending {
                must_change_password: row.must_change,
                must_choose_name: row.must_choose_name,
                must_set_totp: hold == Hold::Totp && !row.must_change,
            },
            username: Some(row.username),
            is_admin: row.is_admin,
            look: Some(look),
        },
        cookie,
    ))
}

#[utoipa::path(post, path = "/api/auth/sign-out", responses((status = OK, body = Me)))]
pub async fn sign_out(State(state): State<AppState>, headers: HeaderMap) -> AppResult<Response> {
    if let Some(token) = cookie_token(&headers) {
        let hash = token_hash(&token);
        sqlx::query!("DELETE FROM sessions WHERE token_hash = ?", hash)
            .execute(&state.db)
            .await?;
    }
    Ok(with_cookie(
        signed_out_me(),
        clear_cookie(is_https(&headers)),
    ))
}

#[utoipa::path(post, path = "/api/auth/sign-out-everywhere", responses((status = OK, body = Me)))]
pub async fn sign_out_everywhere(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let mut tx = crate::db::begin(&state.db).await?;
    end_sessions(&mut tx, session.user_id).await?;
    tx.commit().await?;
    Ok(with_cookie(
        signed_out_me(),
        clear_cookie(is_https(&headers)),
    ))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct PasswordChange {
    /// Not asked while the one-time password is in use.
    current: Option<String>,
    new: String,
    /// The admin's name when the first account claims a new instance and its name is still
    /// unconfirmed; every other caller's is ignored, so the account keeps its name.
    username: Option<String>,
}

/// The only place a chosen password is judged: the server. Sign in never consults it, so an
/// existing password keeps working.
#[derive(Deserialize, utoipa::ToSchema)]
pub struct Candidate {
    candidate: String,
    /// The name being chosen on the claim screen, so the bar judges against it; honoured only
    /// where the session may name itself, and the account's own name otherwise.
    username: Option<String>,
}

/// How strong a candidate password is, for the strength bar. It is judged and gone: never stored,
/// never logged.
#[utoipa::path(post, path = "/api/auth/password/strength", request_body = Candidate, responses((status = OK, body = Strength)))]
pub async fn password_strength(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<Candidate>,
) -> AppResult<Json<Strength>> {
    // A given name is honoured only where the session may name itself: the first account claiming
    // while its name is unconfirmed. Every other caller is judged against its own name.
    let naming = session.hold == Hold::Password && may_name_itself(&state.db, &session).await?;
    let username = match (naming, body.username) {
        (true, Some(name)) => name,
        _ => username_of(&state.db, session.user_id).await?,
    };
    Ok(Json(judge(body.candidate, username).await?))
}

async fn username_of(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    sqlx::query_scalar!("SELECT username FROM users WHERE id = ?", user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::Unauthorized)
}

/// Whether this session may name itself: only the first account, and only while its name is
/// unconfirmed. Nobody else may name itself anywhere, and the first account may not once its
/// name is confirmed; the claim screen and the name question both ask here.
async fn may_name_itself(db: &SqlitePool, session: &Session) -> AppResult<bool> {
    if session.user_id != 1 {
        return Ok(false);
    }
    let row =
        sqlx::query!(r#"SELECT name_confirmed AS "name_confirmed: bool" FROM users WHERE id = 1"#)
            .fetch_optional(db)
            .await?
            .ok_or(AppError::Unauthorized)?;
    Ok(!row.name_confirmed)
}

/// Sets the password. Every other session ends, and this one is replaced by a fresh one.
#[utoipa::path(post, path = "/api/auth/password", request_body = PasswordChange, responses((status = OK, body = Me)))]
pub async fn set_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<PasswordChange>,
) -> AppResult<Response> {
    // Only the claim reads a name, and only from the first account while its name is unconfirmed:
    // there the password is judged against the name chosen with it. Every other caller keeps the
    // account's own name whatever the body says: the name is not validated, judged or saved.
    let naming = session.hold == Hold::Password && may_name_itself(&state.db, &session).await?;
    let chosen = if naming {
        body.username
            .as_deref()
            .map(users::checked_username)
            .transpose()?
    } else {
        None
    };
    let username = match &chosen {
        Some(name) => name.clone(),
        None => username_of(&state.db, session.user_id).await?,
    };
    let verdict = judge(body.new.clone(), username).await?;
    if !verdict.problems.is_empty() {
        return Err(AppError::bad(verdict.problems.join(" ")));
    }
    // The current password is checked before the transaction, which holds the database's one write
    // lock: hashing is slow by design.
    let current = if session.hold == Hold::Password {
        None
    } else {
        let ip = peer.ip();
        let row = sqlx::query!(
            "SELECT username, password_hash FROM users WHERE id = ?",
            session.user_id
        )
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::Unauthorized)?;
        state.auth.admit(ip, Some(&row.username))?;
        let (ok, _) = state
            .auth
            .verify(body.current.unwrap_or_default(), row.password_hash.clone())
            .await?;
        if !ok {
            return Err(AppError::Forbidden("Wrong current password"));
        }
        state.auth.clear(ip, Some(&row.username));
        Some(row.password_hash)
    };
    let hash = state.auth.hash(body.new).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    if let Some(current) = current {
        // Only over the password just checked: one changed meanwhile is not the current one.
        let done = sqlx::query!(
            "UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?",
            hash,
            session.user_id,
            current
        )
        .execute(&mut *tx)
        .await?;
        if done.rows_affected() == 0 {
            return Err(AppError::Forbidden("Wrong current password"));
        }
    } else {
        // The conditional write claims the first password: of two sent at once, one wins. Only a
        // claim that may name confirms a name with it; a taken one refuses the whole write, so
        // nothing is saved.
        let done = if naming {
            sqlx::query!(
                "UPDATE users SET password_hash = ?, must_change = 0, name_confirmed = 1,
                         username = COALESCE(?, username)
                  WHERE id = ? AND must_change = 1",
                hash,
                chosen,
                session.user_id
            )
            .execute(&mut *tx)
            .await
            .map_err(users::name_taken)?
        } else {
            sqlx::query!(
                "UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ? AND must_change = 1",
                hash,
                session.user_id
            )
            .execute(&mut *tx)
            .await?
        };
        if done.rows_affected() == 0 {
            return Err(AppError::Forbidden("Password already set"));
        }
    }
    // The caller's own device keeps its name across the password change: read it before its
    // session ends, so the fresh session below is written under the same name and the phone
    // stays listed.
    let device: Option<String> = sqlx::query_scalar!(
        "SELECT name FROM devices WHERE token_hash = ?",
        session.token_hash
    )
    .fetch_optional(&mut *tx)
    .await?;
    // Every other session of this user ends; the others keep theirs.
    end_sessions(&mut tx, session.user_id).await?;
    tx.commit().await?;
    let (cookie, hold) = start_session(&state.db, session.user_id, &headers, device).await?;
    Ok(with_cookie(
        claimed_me(&state.db, session.user_id, hold).await?,
        cookie,
    ))
}

/// The Me of a user whose password is set: the answer of the routes that leave one signed in.
async fn claimed_me(db: &SqlitePool, user_id: i64, hold: Hold) -> AppResult<Me> {
    let row = sqlx::query!(
        r#"SELECT u.username, u.look,
                  u.role_id = 1 AS "is_admin: bool",
                  (u.id = 1 AND u.name_confirmed = 0) AS "must_choose_name: bool"
           FROM users u
           WHERE u.id = ?"#,
        user_id
    )
    .fetch_one(db)
    .await?;
    Ok(Me {
        status: Status::IN,
        pending: Pending {
            must_change_password: false,
            must_choose_name: row.must_choose_name,
            must_set_totp: hold == Hold::Totp,
        },
        username: Some(row.username),
        is_admin: row.is_admin,
        look: Some(stored_look(&row.look)?),
    })
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NameChoice {
    /// The name to keep or to pick; the same rules as every username.
    username: String,
}

/// The first account of an instance claimed before names were chosen answers once: it keeps its
/// name or picks another. Answering ends the question for good, reset-account
/// included, and only the sign-in name changes.
#[utoipa::path(post, path = "/api/auth/name", request_body = NameChoice, responses((status = OK, body = Me)))]
pub async fn choose_name(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NameChoice>,
) -> AppResult<Json<Me>> {
    // Only the first account, only until it is answered, and only once its password is set.
    if !may_name_itself(&state.db, &session).await? || session.hold == Hold::Password {
        return Err(AppError::Forbidden("Nothing to confirm here"));
    }
    let username = users::checked_username(&body.username)?;
    sqlx::query!(
        "UPDATE users SET username = ?, name_confirmed = 1 WHERE id = 1",
        username
    )
    .execute(&state.db)
    .await
    .map_err(users::name_taken)?;
    Ok(Json(claimed_me(&state.db, 1, session.hold).await?))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct LookChoice {
    /// The look to keep: dark, light or the device's own.
    look: Look,
}

/// Saves how the interface looks for the signed in user; every Me answers it from then on.
#[utoipa::path(put, path = "/api/auth/look", request_body = LookChoice, responses((status = NO_CONTENT)))]
pub async fn set_look(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<LookChoice>,
) -> AppResult<StatusCode> {
    sqlx::query!(
        "UPDATE users SET look = ? WHERE id = ?",
        body.look.as_str(),
        session.user_id
    )
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn throttle_frees_five_then_doubles() {
        let auth = Auth::default();
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        for _ in 0..FREE_ATTEMPTS {
            assert!(auth.admit(ip, None).is_ok());
        }
        // The sixth attempt is counted, then the next must wait.
        assert!(auth.admit(ip, None).is_ok());
        assert!(matches!(
            auth.admit(ip, None),
            Err(AppError::TooMany {
                retry_after_secs: 1
            })
        ));
        auth.clear(ip, None);
        assert!(auth.admit(ip, None).is_ok());
    }

    #[test]
    fn signing_in_to_one_account_does_not_free_the_guesses_at_another() {
        let auth = Auth::default();
        let ip: IpAddr = "10.0.0.3".parse().unwrap();
        for _ in 0..=FREE_ATTEMPTS {
            assert!(auth.admit(ip, Some("admin")).is_ok());
            // Their own account signs in, which frees the address.
            auth.clear(ip, Some("bren"));
        }
        assert!(auth.admit(ip, Some("ADMIN")).is_err());
        // Their own account is not held up, and neither is the admin at home.
        assert!(auth.admit(ip, Some("bren")).is_ok());
        assert!(
            auth.admit("10.0.0.4".parse().unwrap(), Some("admin"))
                .is_ok()
        );
    }

    #[test]
    fn one_ipv6_network_counts_as_one_address() {
        let auth = Auth::default();
        for i in 0..=FREE_ATTEMPTS {
            assert!(
                auth.admit(format!("2001:db8::{i}").parse().unwrap(), None)
                    .is_ok()
            );
        }
        assert!(auth.admit("2001:db8::ff".parse().unwrap(), None).is_err());
        assert!(auth.admit("2001:db8:0:1::1".parse().unwrap(), None).is_ok());
    }

    #[test]
    fn throttle_wait_is_capped() {
        let auth = Auth::default();
        let ip: IpAddr = "10.0.0.2".parse().unwrap();
        {
            let mut map = auth.throttle.lock().unwrap();
            map.insert(
                (ip, None),
                Strikes {
                    failures: 40,
                    blocked_until: Instant::now(),
                },
            );
        }
        assert!(auth.admit(ip, None).is_ok());
        let map = auth.throttle.lock().unwrap();
        let wait = map[&(ip, None)].blocked_until - Instant::now();
        assert!(wait <= MAX_WAIT && Some(wait) > MAX_WAIT.checked_sub(Duration::from_secs(5)));
    }

    #[tokio::test]
    async fn judge_refuses_a_password_scoring_exactly_three() {
        // One notch below the required score: refused, with the reason in plain words.
        let v = judge("violet slate!".to_owned(), "gus".to_owned())
            .await
            .unwrap();
        assert_eq!(v.score, 3);
        assert_eq!(v.problems.len(), 1, "{:?}", v.problems);
        assert!(v.problems[0].contains("Add another word or two"));
    }

    #[tokio::test]
    async fn judge_refuses_each_rule() {
        // Too short.
        let v = judge("Violet! 42".to_owned(), "gus".to_owned())
            .await
            .unwrap();
        assert!(v.problems.iter().any(|p| p.contains("12 characters")));
        // Nothing but letters and digits.
        let v = judge("WovenSlateViolets42".to_owned(), "gus".to_owned())
            .await
            .unwrap();
        assert!(v.problems.iter().any(|p| p.contains("symbol or a space")));
        // Too long.
        let v = judge(format!("{}!", "a".repeat(1025)), "gus".to_owned())
            .await
            .unwrap();
        assert!(v.problems.iter().any(|p| p.contains("1024")));
        // Common.
        let v = judge("password123!".to_owned(), "dana".to_owned())
            .await
            .unwrap();
        assert!(v.score < STRENGTH_MIN_SCORE);
        assert!(v.problems.iter().any(|p| p.contains("common")));
        // Repeated.
        let v = judge("aaaaaaaaaaaa!".to_owned(), "dana".to_owned())
            .await
            .unwrap();
        assert!(v.score < STRENGTH_MIN_SCORE);
        assert!(v.problems.iter().any(|p| p.contains("easy to guess")));
        // Sequential.
        let v = judge("qwertyuiop!1".to_owned(), "dana".to_owned())
            .await
            .unwrap();
        assert!(v.score < STRENGTH_MIN_SCORE);
        // The user's own username.
        let v = judge("gus gus gus gus gus".to_owned(), "gus".to_owned())
            .await
            .unwrap();
        assert!(v.score < STRENGTH_MIN_SCORE);
        assert!(v.problems.iter().any(|p| p.contains("username")));
        // The app's name.
        let v = judge(
            "aethertap aethertap aethertap".to_owned(),
            "dana".to_owned(),
        )
        .await
        .unwrap();
        assert!(v.score < STRENGTH_MIN_SCORE);
        assert!(v.problems.iter().any(|p| p.contains("aethertap")));
    }

    #[tokio::test]
    async fn judge_takes_a_strong_password_quickly_even_at_the_cap() {
        let v = judge("woven slate violets! 42".to_owned(), "gus".to_owned())
            .await
            .unwrap();
        assert_eq!(v.problems, Vec::<String>::new(), "score {}", v.score);
        assert!(v.score >= STRENGTH_MIN_SCORE);
        // 1024 characters must cost no more than the crate's 100-character window.
        let long: String = (0..1023u32)
            .map(|i| char::from(b'a' + (i * 7919 % 26) as u8))
            .collect();
        let started = Instant::now();
        let v = judge(format!("{long}!"), "gus".to_owned()).await.unwrap();
        assert_eq!(v.problems, Vec::<String>::new(), "score {}", v.score);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "judging the longest allowed password took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn one_time_password_shape() {
        let p = one_time_password();
        assert_eq!(p.len(), ONE_TIME_LENGTH);
        assert!(p.bytes().all(|b| ONE_TIME_ALPHABET.contains(&b)));
    }
}
