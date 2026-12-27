//! Passkeys: discoverable WebAuthn, user verification required, so a passkey needs no username
//! and skips two factor. The relying party is the host in the `Origin` header, never `Host`, which
//! reverse proxies rewrite; a passkey is only ever used on the host it was made on.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use webauthn_rs::prelude::{
    CredentialID, DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Url, Uuid, Webauthn, WebauthnBuilder,
};

use crate::AppState;
use crate::auth::{self, Session};
use crate::error::{AppError, AppResult, checked_name};
use crate::identity::NAME;
use crate::time::now;

/// At most this many ceremonies wait in memory at once. They live in this one process and are lost
/// on restart; lift them to the database if Aethertap ever runs as more than one process.
const MAX_CEREMONIES: usize = 1000;
/// At most this many of them started from one address without signing in, so one visitor cannot use
/// them all up and leave everyone else without passkeys.
const SIGN_INS_PER_ADDRESS: usize = 20;
/// A ceremony is good for this long, then dropped, so an abandoned one cannot pile up.
const CEREMONY_LIFE: Duration = Duration::from_mins(5);
const NAME_MAX: usize = 64;

/// A registration or sign-in that started but has not finished yet, kept in memory by a random id.
#[derive(Clone, Default)]
pub struct Ceremonies {
    entries: Arc<Mutex<HashMap<String, Entry>>>,
}

enum Stored {
    Registration {
        registration: PasskeyRegistration,
        name: String,
        rp_id: String,
        /// The user who started it, so only they can finish it.
        user_id: i64,
    },
    SignIn {
        state: DiscoverableAuthentication,
        /// The address it was started from, as the sign in throttle counts them.
        from: IpAddr,
    },
}

struct Entry {
    at: Instant,
    stored: Stored,
}

impl Ceremonies {
    /// Stores a ceremony under a fresh random id, dropping expired ones first and refusing when
    /// full. The id is what the browser sends back to finish.
    fn insert(&self, stored: Stored) -> AppResult<String> {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let at = Instant::now();
        map.retain(|_, entry| at.duration_since(entry.at) < CEREMONY_LIFE);
        if map.len() >= MAX_CEREMONIES {
            return Err(AppError::TooMany {
                retry_after_secs: 1,
            });
        }
        if let Stored::SignIn { from, .. } = &stored {
            let held = map
                .values()
                .filter(|e| matches!(&e.stored, Stored::SignIn { from: f, .. } if f == from))
                .count();
            if held >= SIGN_INS_PER_ADDRESS {
                return Err(AppError::TooMany {
                    retry_after_secs: 60,
                });
            }
        }
        let mut bytes = [0u8; 16];
        rand::fill(&mut bytes);
        let id = hex::encode(bytes);
        map.insert(id.clone(), Entry { at, stored });
        Ok(id)
    }

    /// Removes and returns a live ceremony's state, or None if the id is unknown or expired.
    fn take(&self, id: &str) -> Option<Stored> {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = map.remove(id)?;
        if entry.at.elapsed() >= CEREMONY_LIFE {
            return None;
        }
        Some(entry.stored)
    }

    pub(crate) fn insert_registration(
        &self,
        registration: PasskeyRegistration,
        name: String,
        rp_id: String,
        user_id: i64,
    ) -> AppResult<String> {
        self.insert(Stored::Registration {
            registration,
            name,
            rp_id,
            user_id,
        })
    }

    pub(crate) fn insert_sign_in(
        &self,
        state: DiscoverableAuthentication,
        from: IpAddr,
    ) -> AppResult<String> {
        self.insert(Stored::SignIn {
            state,
            from: auth::counted_as(from),
        })
    }

    /// Takes a registration only when it belongs to `user_id` and was started on `rp_id`. A ceremony
    /// that is not theirs is left in place, so its owner can still finish it.
    pub(crate) fn take_registration_for(
        &self,
        id: &str,
        user_id: i64,
        rp_id: &str,
    ) -> Option<(PasskeyRegistration, String)> {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let theirs = match map.get(id) {
            Some(entry) if entry.at.elapsed() < CEREMONY_LIFE => matches!(
                &entry.stored,
                Stored::Registration {
                    user_id: stored_user,
                    rp_id: stored_rp,
                    ..
                } if *stored_user == user_id && *stored_rp == rp_id
            ),
            _ => false,
        };
        if !theirs {
            return None;
        }
        match map.remove(id)?.stored {
            Stored::Registration {
                registration, name, ..
            } => Some((registration, name)),
            Stored::SignIn { .. } => None,
        }
    }

    pub(crate) fn take_sign_in(&self, id: &str) -> Option<DiscoverableAuthentication> {
        match self.take(id)? {
            Stored::SignIn { state, .. } => Some(state),
            Stored::Registration { .. } => None,
        }
    }
}

/// Builds the per-request relying party from the `Origin` header: its host is the rp id, the origin
/// itself the allowed origin. A missing or unparsable Origin, or one whose host is not a usable
/// domain, is refused with 400.
fn relying_party(headers: &HeaderMap) -> AppResult<(String, Webauthn)> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::bad("Missing Origin"))?;
    let url = Url::parse(origin).map_err(|_| AppError::bad("Bad Origin"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::bad("Bad Origin"));
    }
    let rp_id = url
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| AppError::bad("Bad Origin"))?
        .to_owned();
    let webauthn = WebauthnBuilder::new(&rp_id, &url)
        .and_then(|builder| builder.rp_name(NAME).build())
        .map_err(|_| AppError::bad("This origin cannot host a passkey"))?;
    Ok((rp_id, webauthn))
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct StoredPasskey {
    id: i64,
    name: String,
    created_at: i64,
    last_used_at: Option<i64>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Methods {
    /// Whether two factor is on for the signed in user.
    totp: bool,
    passkeys: Vec<StoredPasskey>,
}

/// The signed in user's own ways in: two factor, and their passkeys by name.
#[utoipa::path(get, path = "/api/auth/methods", responses((status = OK, body = Methods)))]
pub async fn methods(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Methods>> {
    let totp = sqlx::query_scalar!(
        "SELECT totp_secret FROM users WHERE id = ?",
        session.user_id
    )
    .fetch_one(&state.db)
    .await?
    .is_some();
    let passkeys = sqlx::query_as!(
        StoredPasskey,
        "SELECT id AS \"id!\", name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY id",
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(Methods { totp, passkeys }))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct StartBody {
    password: String,
    name: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Challenge {
    /// The id the browser sends back to finish this ceremony.
    ceremony: String,
    /// The `publicKey` object for the browser's `parseCreationOptionsFromJSON`.
    options: Value,
}

/// Starts adding a passkey. The password is asked again, and the key is required to be resident
/// (discoverable) with user verification, so it can sign in with no username.
#[utoipa::path(post, path = "/api/auth/passkeys/start", request_body = StartBody, responses((status = OK, body = Challenge)))]
pub async fn start(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    axum::Extension(session): axum::Extension<Session>,
    headers: HeaderMap,
    Json(body): Json<StartBody>,
) -> AppResult<Json<Challenge>> {
    let name = checked_name(&body.name, NAME_MAX)?;
    let (rp_id, webauthn) = relying_party(&headers)?;
    state
        .auth
        .confirm_password(&state.db, peer.ip(), session.user_id, body.password)
        .await?;
    // The user handle is a UUID made once, from 16 random bytes, and kept for later ceremonies.
    // One statement makes it and keeps it: two first passkeys started at the same moment come
    // back with the same handle, so neither key is left that can never sign in.
    let mut bytes = [0u8; 16];
    rand::fill(&mut bytes);
    let row = sqlx::query!(
        "UPDATE users SET webauthn_id = COALESCE(webauthn_id, ?) WHERE id = ?
         RETURNING username, webauthn_id",
        Uuid::from_bytes(bytes).to_string(),
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;
    let handle = Uuid::parse_str(row.webauthn_id.as_deref().unwrap_or_default())
        .map_err(|_| AppError::Internal("stored webauthn id is not a uuid".to_owned()))?;
    // Never re-issue a credential the user already has.
    let existing = sqlx::query_scalar!(
        "SELECT credential FROM passkeys WHERE user_id = ?",
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    let exclude: Vec<CredentialID> = existing
        .into_iter()
        .filter_map(|c| serde_json::from_str::<Passkey>(&c).ok())
        .map(|passkey| passkey.cred_id().clone())
        .collect();
    let (mut ccr, registration) = webauthn
        .start_passkey_registration(handle, &row.username, &row.username, Some(exclude))
        .map_err(|e| AppError::Internal(format!("passkey start: {e}")))?;
    // webauthn-rs leaves the resident key off; a passkey must be discoverable.
    let selection = ccr
        .public_key
        .authenticator_selection
        .get_or_insert_with(Default::default);
    selection.require_resident_key = true;
    selection.resident_key = Some(
        serde_json::from_value(Value::from("required"))
            .map_err(|e| AppError::Internal(format!("resident key: {e}")))?,
    );
    let ceremony =
        state
            .ceremonies
            .insert_registration(registration, name, rp_id, session.user_id)?;
    let options = serde_json::to_value(&ccr.public_key)
        .map_err(|e| AppError::Internal(format!("options: {e}")))?;
    Ok(Json(Challenge { ceremony, options }))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct FinishBody {
    ceremony: String,
    /// The browser's `PublicKeyCredential.toJSON()` for the registration.
    #[schema(value_type = Object)]
    credential: RegisterPublicKeyCredential,
}

/// Finishes adding a passkey and stores it for this user and rp id.
#[utoipa::path(post, path = "/api/auth/passkeys/finish", request_body = FinishBody, responses((status = NO_CONTENT)))]
pub async fn finish(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    headers: HeaderMap,
    Json(body): Json<FinishBody>,
) -> AppResult<StatusCode> {
    let (rp_id, webauthn) = relying_party(&headers)?;
    let (registration, name) = state
        .ceremonies
        .take_registration_for(&body.ceremony, session.user_id, &rp_id)
        .ok_or_else(|| AppError::bad("That registration is gone"))?;
    let passkey = webauthn
        .finish_passkey_registration(&body.credential, &registration)
        .map_err(|_| AppError::bad("That passkey did not complete"))?;
    let credential =
        serde_json::to_string(&passkey).map_err(|e| AppError::Internal(format!("passkey: {e}")))?;
    sqlx::query!(
        "INSERT INTO passkeys (user_id, name, rp_id, credential, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, NULL)",
        session.user_id,
        name,
        rp_id,
        credential,
        now()
    )
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct DeleteBody {
    password: String,
}

/// Removes one of the user's own passkeys; the password is asked again. Another user's id is as if
/// it did not exist.
#[utoipa::path(delete, path = "/api/auth/passkeys/{id}", params(("id" = i64, Path)), request_body = DeleteBody, responses((status = NO_CONTENT)))]
pub async fn remove(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<DeleteBody>,
) -> AppResult<StatusCode> {
    state
        .auth
        .confirm_password(&state.db, peer.ip(), session.user_id, body.password)
        .await?;
    let done = sqlx::query!(
        "DELETE FROM passkeys WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Starts a passkey sign-in with no username: the browser discovers which key to use. Open, and
/// the rp id comes from the Origin, so it works on whatever host the user is on.
#[utoipa::path(post, path = "/api/auth/passkey/sign-in/start", responses((status = OK, body = Challenge)))]
pub async fn sign_in_start(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> AppResult<Json<Challenge>> {
    let (_, webauthn) = relying_party(&headers)?;
    let (request, state_of) = webauthn
        .start_discoverable_authentication()
        .map_err(|e| AppError::Internal(format!("passkey sign in start: {e}")))?;
    let ceremony = state.ceremonies.insert_sign_in(state_of, peer.ip())?;
    // Only the publicKey goes out; the browser will not use conditional mediation.
    let options = serde_json::to_value(&request.public_key)
        .map_err(|e| AppError::Internal(format!("options: {e}")))?;
    Ok(Json(Challenge { ceremony, options }))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct SignInFinishBody {
    ceremony: String,
    /// The browser's `PublicKeyCredential.toJSON()` for the authentication.
    #[schema(value_type = Object)]
    credential: Answered,
}

/// The browser's answer, read as the request arrives. A malformed one still reaches the handler,
/// so it is counted and refused in the same words as every other failure.
#[derive(Deserialize)]
#[serde(untagged)]
enum Answered {
    Right(Box<PublicKeyCredential>),
    Malformed(serde::de::IgnoredAny),
}

/// The refusal every failure of a passkey sign in gives, the same words each time: a key that no
/// longer works, a reset one, a spent ceremony and a malformed answer all say this, so the page
/// it is shown on learns the key must be answered with a password.
const REFUSED: &str = "That passkey does not work here";

/// Finishes a passkey sign-in: the user handle names the user, their passkeys for this rp id are
/// tried, and a good one starts a session. A passkey skips two factor. Every failure reads as
/// [`REFUSED`], and every attempt is counted before anything is checked.
#[utoipa::path(post, path = "/api/auth/passkey/sign-in/finish", request_body = SignInFinishBody, responses((status = OK, body = auth::Me)))]
pub async fn sign_in_finish(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<SignInFinishBody>,
) -> AppResult<Response> {
    let ip = peer.ip();
    state.auth.admit(ip, None)?;
    let (rp_id, webauthn) = relying_party(&headers)?;
    let Some(ceremony) = state.ceremonies.take_sign_in(&body.ceremony) else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    let Answered::Right(credential) = body.credential else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    let Ok((handle, cred_id)) = webauthn.identify_discoverable_authentication(&credential) else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    let user = sqlx::query!(
        r#"SELECT u.id, u.username, u.password_hash, u.must_change AS "must_change: bool"
           FROM users u
           WHERE u.webauthn_id = ?"#,
        handle.to_string()
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(user) = user else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    // A one-time password user has no passkeys (a reset clears them) and may not sign in with one.
    if user.must_change {
        return Err(AppError::SignInRefused(REFUSED));
    }
    // Only this user's passkeys made on this rp id, and only the one the browser used.
    let rows = sqlx::query!(
        "SELECT id, credential FROM passkeys WHERE user_id = ? AND rp_id = ?",
        user.id,
        rp_id
    )
    .fetch_all(&state.db)
    .await?;
    let mut passkey = None;
    let mut passkey_id = 0;
    for row in rows {
        if let Ok(found) = serde_json::from_str::<Passkey>(&row.credential)
            && found.cred_id().as_slice() == cred_id
        {
            passkey = Some(found);
            passkey_id = row.id;
            break;
        }
    }
    let Some(mut passkey) = passkey else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    let Ok(result) =
        webauthn.finish_discoverable_authentication_v2(&credential, ceremony, &passkey)
    else {
        return Err(AppError::SignInRefused(REFUSED));
    };
    passkey.update_credential(&result);
    let credential =
        serde_json::to_string(&passkey).map_err(|e| AppError::Internal(format!("passkey: {e}")))?;
    sqlx::query!(
        "UPDATE passkeys SET credential = ?, last_used_at = ? WHERE id = ?",
        credential,
        now(),
        passkey_id
    )
    .execute(&state.db)
    .await?;
    state.auth.clear(ip, Some(&user.username));
    // The session starts only over the hash the user row carried, so a password changed or
    // reset meanwhile ends this sign in.
    let (cookie, hold) =
        auth::start_session(&state.db, user.id, &headers, None, &user.password_hash).await?;
    let mut response = Json(auth::claimed_me(&state.db, user.id, hold).await?).into_response();
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_browsers_answer_is_read_and_a_malformed_one_still_arrives() {
        let read = |credential: Value| {
            serde_json::from_value::<SignInFinishBody>(
                serde_json::json!({ "ceremony": "c", "credential": credential }),
            )
            .unwrap()
            .credential
        };
        let answer = serde_json::json!({
            "id": "AQID", "rawId": "AQID", "type": "public-key",
            "authenticatorAttachment": "platform", "clientExtensionResults": {},
            "response": {
                "authenticatorData": "BAUG", "clientDataJSON": "BwgJ",
                "signature": "CgsM", "userHandle": "DQ4P"
            }
        });
        let Answered::Right(credential) = read(answer) else {
            panic!("a browser's answer reads as malformed");
        };
        assert_eq!(credential.raw_id, [1, 2, 3]);
        assert_eq!(credential.get_user_unique_id(), Some(&[13, 14, 15][..]));
        assert!(matches!(
            read(serde_json::json!({})),
            Answered::Malformed(_)
        ));
        assert!(matches!(read(Value::Null), Answered::Malformed(_)));
    }

    #[tokio::test]
    async fn the_first_passkey_id_is_made_once() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path()).await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, must_change, created_at)
             VALUES (1, 'admin', 'x', 1, 1)",
        )
        .execute(&db)
        .await
        .unwrap();
        // Two first passkeys started at the same moment: the statement makes the id when there
        // is none and keeps the one that stands, so both come back with the same handle and
        // neither key is left that can never sign in.
        let mut a = [0u8; 16];
        rand::fill(&mut a);
        let mut b = [0u8; 16];
        rand::fill(&mut b);
        let query = "UPDATE users SET webauthn_id = COALESCE(webauthn_id, ?) WHERE id = ?
                     RETURNING username, webauthn_id";
        let first: (String, Option<String>) = sqlx::query_as(query)
            .bind(Uuid::from_bytes(a).to_string())
            .bind(1)
            .fetch_one(&db)
            .await
            .unwrap();
        let second: (String, Option<String>) = sqlx::query_as(query)
            .bind(Uuid::from_bytes(b).to_string())
            .bind(1)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(first, second);
        // And the handle is a uuid the user row keeps.
        let stored: String = sqlx::query_scalar("SELECT webauthn_id FROM users WHERE id = 1")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(stored, first.1.clone().unwrap());
        assert!(Uuid::parse_str(&stored).is_ok());
    }
}
