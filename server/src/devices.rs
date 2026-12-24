//! Phones and tablets: the signed in user's devices. Each is an ordinary session under a name,
//! made by a sign in that names it, as the Android app does. Settings lists them and removes one,
//! which ends its session at once.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde::Serialize;

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::time::now;

/// One of the signed in user's devices: the session it signed in with, under a name.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Device {
    id: i64,
    name: String,
    created_at: i64,
    /// When its session was last used or pushed back, as the sessions table keeps it.
    last_used_at: i64,
}

/// The signed in user's own devices, each with its session's last use. A device whose session has
/// expired is left out, as its cookie no longer signs in.
#[utoipa::path(get, path = "/api/devices", responses((status = OK, body = [Device])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<Device>>> {
    let devices = sqlx::query_as!(
        Device,
        r#"SELECT d.id AS "id!", d.name, d.created_at, s.refreshed_at AS "last_used_at!"
             FROM devices d JOIN sessions s ON s.token_hash = d.token_hash
            WHERE d.user_id = ? AND s.expires_at > ?
            ORDER BY d.id"#,
        session.user_id,
        now()
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(devices))
}

/// Removes one of the user's own devices and ends its session at once. Another user's id is as if
/// it did not exist.
#[utoipa::path(delete, path = "/api/devices/{id}", params(("id" = i64, Path)), responses((status = NO_CONTENT)))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    // The session goes first; the device row follows it by CASCADE.
    let done = sqlx::query!(
        "DELETE FROM sessions
          WHERE token_hash = (SELECT token_hash FROM devices WHERE id = ? AND user_id = ?)",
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
