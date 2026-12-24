//! TOTP: RFC 6238 one-time codes (HMAC-SHA1, 30 s steps, 6 digits) and the routes that turn two
//! factor on and off. A code counts once: its step is spent in the same SQL statement that checks
//! it, so a code sent twice at once still counts once.

use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::StatusCode;
use hmac::{Hmac, KeyInit, Mac};
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use sha1::Sha1;
use sqlx::SqlitePool;
use std::fmt::Write;
use std::net::SocketAddr;

use crate::AppState;
use crate::auth::{Hold, Session};
use crate::error::{AppError, AppResult};
use crate::settings::{self, Setting};
use crate::time::now;

const PERIOD: i64 = 30;
const DIGITS: usize = 6;
/// The shared secret's length in bytes: 160 bits, what RFC 6238 recommends for SHA1.
const SECRET_BYTES: usize = 20;
/// A code is accepted for the current step and this many steps either side, for clock drift.
const WINDOW: i64 = 1;

type HmacSha1 = Hmac<Sha1>;

/// A fresh shared secret: 20 random bytes.
pub fn new_secret() -> [u8; SECRET_BYTES] {
    let mut bytes = [0u8; SECRET_BYTES];
    rand::fill(&mut bytes);
    bytes
}

const BASE32_ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// base32 (RFC 4648) without padding, uppercase, the shape an authenticator app wants.
pub fn base32_encode(secret: &[u8]) -> String {
    let mut out = String::with_capacity(secret.len().div_ceil(5) * 8);
    let mut buffer: u64 = 0;
    let mut bits = 0;
    for &byte in secret {
        buffer = (buffer << 8) | u64::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(char::from(
                BASE32_ALPHABET[((buffer >> bits) & 0x1f) as usize],
            ));
        }
    }
    if bits > 0 {
        out.push(char::from(
            BASE32_ALPHABET[((buffer << (5 - bits)) & 0x1f) as usize],
        ));
    }
    out
}

/// Decodes base32, ignoring padding and case; None if a character is not in the alphabet.
pub fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let mut buffer: u64 = 0;
    let mut bits = 0;
    let mut out = Vec::with_capacity(text.len() * 5 / 8);
    for &c in text.as_bytes() {
        let c = c.to_ascii_uppercase();
        if c == b'=' {
            continue;
        }
        let value = BASE32_ALPHABET.iter().position(|&a| a == c)? as u64;
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

/// The 6 digit code for a step: HMAC-SHA1 of the step, truncated as RFC 4226 describes.
fn code_at(secret: &[u8], step: i64) -> String {
    let mut mac = HmacSha1::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(&step.to_be_bytes());
    let tag = mac.finalize().into_bytes();
    let offset = usize::from(tag[tag.len() - 1] & 0x0f);
    let binary = u32::from(tag[offset] & 0x7f) << 24
        | u32::from(tag[offset + 1]) << 16
        | u32::from(tag[offset + 2]) << 8
        | u32::from(tag[offset + 3]);
    // Six digits, zero padded; DIGITS is 6 and the modulus has 7 digits, so this always fits.
    format!("{:0DIGITS$}", binary % 1_000_000, DIGITS = DIGITS)
}

/// Whether two equal-length codes match, without branching on the first difference.
fn codes_match(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

/// The step whose code matches `code`, within one step of the given unix time, or None if the
/// code is not a 6 digit code from the secret in the accepted window.
pub fn matching_step(secret: &[u8], code: &str, unix_time: i64) -> Option<i64> {
    if code.len() != DIGITS || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let current = unix_time.div_euclid(PERIOD);
    (current - WINDOW..=current + WINDOW).find(|&step| codes_match(code, &code_at(secret, step)))
}

/// The code a base32 secret gives for the step containing the given unix time, or None if the
/// secret is not base32. Used to preview a code and to prove a code works in the tests.
pub fn current_code(secret_b32: &str, unix_time: i64) -> Option<String> {
    let secret = base32_decode(secret_b32)?;
    Some(code_at(&secret, unix_time.div_euclid(PERIOD)))
}

/// percent-encodes the account label, leaving RFC 3986 unreserved characters as they are.
fn percent_encode(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    for byte in label.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(*byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// The URI an authenticator app adds from the QR or by hand.
pub fn otpauth_uri(username: &str, secret_b32: &str) -> String {
    format!(
        "otpauth://totp/Aethertap:{}?secret={}&issuer=Aethertap&algorithm=SHA1&digits=6&period={PERIOD}",
        percent_encode(username),
        secret_b32
    )
}

/// The QR of a URI as an SVG string, for the app to scan.
pub(crate) fn qr_svg(uri: &str) -> AppResult<String> {
    let code =
        qrcode::QrCode::new(uri.as_bytes()).map_err(|e| AppError::Internal(format!("QR: {e}")))?;
    Ok(code.render::<qrcode::render::svg::Color>().build())
}

/// Checks a code against a stored base32 secret and, if right, spends its step in the same
/// statement that checks it. True only when this call spent it: false for a wrong or already
/// spent code, so a code sent twice at once counts once.
pub(crate) async fn verify_and_spend(
    db: &SqlitePool,
    user_id: i64,
    secret_b32: &str,
    code: &str,
) -> AppResult<bool> {
    let secret = base32_decode(secret_b32)
        .ok_or_else(|| AppError::Internal("stored TOTP secret is not base32".to_owned()))?;
    let Some(step) = matching_step(&secret, code, now()) else {
        return Ok(false);
    };
    let done = sqlx::query!(
        "UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)",
        step,
        user_id,
        step
    )
    .execute(db)
    .await?;
    Ok(done.rows_affected() == 1)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct StartBody {
    /// Not asked right after a sign in that must set two factor up.
    #[serde(default)]
    password: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct StartResponse {
    /// The secret in base32, for typing into an app by hand.
    secret: String,
    uri: String,
    qr_svg: String,
}

/// Offers a pending secret to set up. The password is asked again: nothing changes how the app is
/// entered without it. The secret is only live once a code from it is confirmed.
#[utoipa::path(post, path = "/api/auth/totp/start", request_body = StartBody, responses((status = OK, body = StartResponse)))]
pub async fn start(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<StartBody>,
) -> AppResult<Json<StartResponse>> {
    // A session held for two factor has only just signed in, and can do nothing else.
    if session.hold != Hold::Totp {
        state
            .auth
            .confirm_password(&state.db, peer.ip(), session.user_id, body.password)
            .await?;
    }
    let username = sqlx::query_scalar!("SELECT username FROM users WHERE id = ?", session.user_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::Unauthorized)?;
    let secret_b32 = base32_encode(&new_secret());
    sqlx::query!(
        "UPDATE users SET totp_pending = ? WHERE id = ?",
        secret_b32,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    let uri = otpauth_uri(&username, &secret_b32);
    let qr_svg = qr_svg(&uri)?;
    Ok(Json(StartResponse {
        secret: secret_b32,
        uri,
        qr_svg,
    }))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct ConfirmBody {
    code: String,
}

/// Turns two factor on: a code from the pending secret proves the app holds it, and the pending
/// secret becomes the live one. A wrong code leaves everything as it was.
#[utoipa::path(post, path = "/api/auth/totp/confirm", request_body = ConfirmBody, responses((status = NO_CONTENT)))]
pub async fn confirm(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<ConfirmBody>,
) -> AppResult<StatusCode> {
    let pending = sqlx::query_scalar!(
        "SELECT totp_pending FROM users WHERE id = ?",
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?
    .flatten()
    .ok_or_else(|| AppError::bad("Nothing to confirm yet"))?;
    let secret = base32_decode(&pending)
        .ok_or_else(|| AppError::Internal("stored TOTP secret is not base32".to_owned()))?;
    let Some(step) = matching_step(&secret, body.code.trim(), now()) else {
        return Err(AppError::bad("That code is not right"));
    };
    // The pending value is in the condition, so two confirms at once spend the secret once.
    let done = sqlx::query!(
        "UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ?
         WHERE id = ? AND totp_pending = ?",
        step,
        session.user_id,
        pending
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad("Nothing to confirm yet"));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct DisableBody {
    password: String,
}

/// Turns two factor off and forgets any pending secret. The password is asked again.
#[utoipa::path(post, path = "/api/auth/totp/disable", request_body = DisableBody, responses((status = NO_CONTENT)))]
pub async fn disable(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<DisableBody>,
) -> AppResult<StatusCode> {
    let values = settings::load(&state.db).await?;
    if values.get(Setting::RequireTotp.key()) == Some(&Value::Bool(true)) {
        return Err(AppError::Forbidden("Two factor is required on this server"));
    }
    state
        .auth
        .confirm_password(&state.db, peer.ip(), session.user_id, body.password)
        .await?;
    sqlx::query!(
        "UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?",
        session.user_id
    )
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 6238's test secret: the ASCII digits "12345678901234567890".
    fn rfc_secret() -> Vec<u8> {
        b"12345678901234567890".to_vec()
    }

    #[test]
    fn rfc_6238_sha1_vectors() {
        // T = 59 is step 1, T = 1111111109 is step 37037036.
        assert_eq!(code_at(&rfc_secret(), 59 / 30), "287082");
        assert_eq!(code_at(&rfc_secret(), 1_111_111_109 / 30), "081804");
    }

    #[test]
    fn matching_step_finds_the_current_code() {
        let secret = rfc_secret();
        assert_eq!(matching_step(&secret, "287082", 59), Some(1));
        assert_eq!(
            matching_step(&secret, "081804", 1_111_111_109),
            Some(37_037_036)
        );
    }

    #[test]
    fn matching_step_rejects_the_wrong_shape() {
        let secret = rfc_secret();
        assert_eq!(matching_step(&secret, "12345", 59), None);
        assert_eq!(matching_step(&secret, "1234567", 59), None);
        assert_eq!(matching_step(&secret, "abc123", 59), None);
    }

    #[test]
    fn the_window_is_one_step_either_side() {
        let secret = rfc_secret();
        let step = 100;
        let code = code_at(&secret, step);
        let middle = step * PERIOD;
        // The current step, and one either side, are accepted.
        assert_eq!(matching_step(&secret, &code, middle), Some(step));
        assert_eq!(matching_step(&secret, &code, middle + PERIOD), Some(step));
        assert_eq!(matching_step(&secret, &code, middle - PERIOD), Some(step));
        // Two steps out is not.
        assert_eq!(matching_step(&secret, &code, middle + 2 * PERIOD), None);
        assert_eq!(matching_step(&secret, &code, middle - 2 * PERIOD), None);
    }

    #[test]
    fn base32_round_trips() {
        let secret = new_secret();
        let text = base32_encode(&secret);
        assert!(
            text.chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        );
        assert!(!text.contains('='));
        assert_eq!(base32_decode(&text).unwrap(), secret.to_vec());
        // The RFC 4648 vector: "foobar".
        assert_eq!(base32_encode(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32_decode("mzxw6ytboi").unwrap(), b"foobar".to_vec());
        assert_eq!(
            base32_decode("MZXW6YTBOI======").unwrap(),
            b"foobar".to_vec()
        );
    }

    #[test]
    fn base32_rejects_letters_outside_the_alphabet() {
        assert!(base32_decode("0189").is_none());
    }

    #[test]
    fn the_uri_and_qr_are_built_from_the_username() {
        let uri = otpauth_uri("ada", "JBSWY3DP");
        assert_eq!(
            uri,
            "otpauth://totp/Aethertap:ada?secret=JBSWY3DP&issuer=Aethertap&algorithm=SHA1&digits=6&period=30"
        );
        assert_eq!(percent_encode("a b+c"), "a%20b%2Bc");
    }
}
