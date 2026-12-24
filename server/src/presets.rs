//! Saved sheet settings. Every user keeps presets of their own beside the built-in one.

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::time::now;

pub use aethertap_print::presets::{
    AiApply, AiUpscale, ArtPick, Cutting, DPI_CHOICES, GuidePlace, GuideShape, Marks, Sheet,
};

#[derive(Serialize, utoipa::ToSchema)]
pub struct Preset {
    id: i64,
    name: String,
    sheet: Sheet,
    /// When a print last used it.
    used_at: i64,
    /// The built-in layout: never saved over, renamed or deleted; a print using it keeps its
    /// layout as it is until a new preset is made from it.
    locked: bool,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PresetChange {
    name: String,
    sheet: Sheet,
}

/// The name of the locked preset; nobody may name a preset it, in any case.
pub const DEFAULT_PRESET: &str = "Default";

/// Seeds the default preset on a fresh install, locked.
pub async fn seed(db: &SqlitePool) -> AppResult<()> {
    let sheet =
        serde_json::to_string(&Sheet::default()).map_err(|e| AppError::Internal(e.to_string()))?;
    let at = now();
    sqlx::query!(
        "INSERT INTO presets (name, sheet, is_default, locked, updated_at)
         SELECT ?, ?, 1, 1, ? WHERE NOT EXISTS (SELECT 1 FROM presets)",
        DEFAULT_PRESET,
        sheet,
        at
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The preset the user used last, which their new print starts from; the built-in one when
/// they have used none yet. Only its page setup is taken: the art, the upscaling and the DPI
/// belong to the print.
pub async fn last_used(db: &SqlitePool, user_id: i64) -> AppResult<Option<(i64, Sheet)>> {
    let row = sqlx::query!(
        r#"SELECT p.id AS "id!", p.sheet FROM presets p
           WHERE p.locked = 1 OR p.user_id = ?
           ORDER BY p.id = (SELECT last_preset_id FROM users WHERE id = ?) DESC, p.locked DESC, p.id
           LIMIT 1"#,
        user_id,
        user_id
    )
    .fetch_optional(db)
    .await?;
    row.map(|r| {
        serde_json::from_str::<Sheet>(&r.sheet)
            .map(|s| (r.id, s.page_setup()))
            .map_err(|e| AppError::Internal(e.to_string()))
    })
    .transpose()
}

/// Marks a preset as the one the user used last. A preset another user owns is not the user's
/// to mark, and answers as if it did not exist.
pub async fn touch(db: &SqlitePool, user_id: i64, id: i64) -> AppResult<()> {
    let at = now();
    let done = sqlx::query!(
        "UPDATE presets SET used_at = ? WHERE id = ? AND (locked = 1 OR user_id = ?)",
        at,
        id,
        user_id
    )
    .execute(db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    sqlx::query!(
        "UPDATE users SET last_preset_id = ? WHERE id = ?",
        id,
        user_id
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The locked preset and the user's own presets, by name.
#[utoipa::path(get, path = "/api/presets", responses((status = OK, body = [Preset])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<Preset>>> {
    let rows = sqlx::query!(
        r#"SELECT id AS "id!", name, sheet, used_at, locked AS "locked: bool" FROM presets
           WHERE locked = 1 OR user_id = ? ORDER BY name COLLATE NOCASE"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let sheet =
            serde_json::from_str(&r.sheet).map_err(|e| AppError::Internal(e.to_string()))?;
        out.push(Preset {
            id: r.id,
            name: r.name,
            sheet,
            used_at: r.used_at,
            locked: r.locked,
        });
    }
    Ok(Json(out))
}

fn checked(change: &PresetChange) -> AppResult<(String, String)> {
    let name = change.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::bad("Name must be 1 to 80 characters"));
    }
    change.sheet.check()?;
    // A preset holds only the page setup: what was sent of the art, the upscaling and the DPI
    // takes the built-in's values, which belong to the print.
    let sheet = serde_json::to_string(&change.sheet.clone().page_setup())
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok((name.to_owned(), sheet))
}

/// A preset never takes the default's name, in any case; the reply is the one a taken name gets.
fn free_name(name: &str) -> AppResult<()> {
    if name.eq_ignore_ascii_case(DEFAULT_PRESET) {
        return Err(AppError::bad("You already have a preset with this name"));
    }
    Ok(())
}

/// Refuses a change to a preset the user cannot see, or to a locked one. Another user's preset
/// answers as if it did not exist.
async fn unlocked(db: &SqlitePool, id: i64, user_id: i64) -> AppResult<()> {
    let locked = sqlx::query_scalar!(
        r#"SELECT locked AS "locked: bool" FROM presets
           WHERE id = ? AND (locked = 1 OR user_id = ?)"#,
        id,
        user_id
    )
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)?;
    if locked {
        return Err(AppError::bad(
            "This preset is locked: make a new preset from it to change the layout",
        ));
    }
    Ok(())
}

fn name_taken(e: sqlx::Error) -> AppError {
    match &e {
        sqlx::Error::Database(d) if d.is_unique_violation() => {
            AppError::bad("You already have a preset with this name")
        }
        _ => AppError::from(e),
    }
}

/// Saves a layout as a new preset under a name of its own. Every signed in user makes their own
/// presets; the locked one is everyone's and nobody's name may take it.
#[utoipa::path(post, path = "/api/presets", request_body = PresetChange, responses((status = OK, body = [Preset])))]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(change): Json<PresetChange>,
) -> AppResult<Json<Vec<Preset>>> {
    let (name, sheet) = checked(&change)?;
    free_name(&name)?;
    let at = now();
    let id = sqlx::query_scalar!(
        r#"INSERT INTO presets (name, user_id, sheet, is_default, updated_at)
           VALUES (?, ?, ?, 0, ?) RETURNING id AS "id!""#,
        name,
        session.user_id,
        sheet,
        at
    )
    .fetch_one(&state.db)
    .await
    .map_err(name_taken)?;
    // A preset just made is where its maker's next print starts.
    touch(&state.db, session.user_id, id).await?;
    list(State(state), axum::Extension(session)).await
}

/// Renames a preset or saves a layout over it; only the user it belongs to can.
#[utoipa::path(put, path = "/api/presets/{id}", params(("id" = i64, Path)), request_body = PresetChange, responses((status = OK, body = [Preset])))]
pub async fn update(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(change): Json<PresetChange>,
) -> AppResult<Json<Vec<Preset>>> {
    unlocked(&state.db, id, session.user_id).await?;
    let (name, sheet) = checked(&change)?;
    free_name(&name)?;
    let at = now();
    let done = sqlx::query!(
        "UPDATE presets SET name = ?, sheet = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        name,
        sheet,
        at,
        id,
        session.user_id
    )
    .execute(&state.db)
    .await
    .map_err(name_taken)?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    list(State(state), axum::Extension(session)).await
}

/// Deletes one of the user's presets; prints that used it keep their layout. The locked
/// one stays, and so does every other user's.
#[utoipa::path(delete, path = "/api/presets/{id}", params(("id" = i64, Path)), responses((status = OK, body = [Preset])))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<Preset>>> {
    unlocked(&state.db, id, session.user_id).await?;
    let done = sqlx::query!(
        "DELETE FROM presets WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    list(State(state), axum::Extension(session)).await
}
