//! Prints sent to another user. Sending makes a copy that is the receiver's: they accept or refuse
//! it, and an accepted one exports, queues and counts like their own prints, but never changes.

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::export;
use crate::presets::Sheet;
use crate::prints::{Removed, Slot, json, parse, sheets};
use crate::time::{now, now_ms};

/// Where a print sent to a user stands.
#[derive(Clone, Copy, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum SendState {
    /// The user has not answered yet.
    Waiting,
    Accepted,
    Refused,
}

/// One other user, as Add to queue lists them for a print.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Recipient {
    id: i64,
    username: String,
    /// What became of this print the last time it was sent to them; none when it never was.
    state: Option<SendState>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SendTo {
    user_id: i64,
}

/// A print somebody sent to the user, as the Decks page lists it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct ReceivedPrint {
    id: i64,
    name: String,
    /// The sender's username; none once their account is gone.
    from: Option<String>,
    /// When it was sent.
    sent_at: i64,
    /// Not accepted or refused yet.
    waiting: bool,
    sheets: usize,
    /// Slots holding a card.
    cards: usize,
    dpi: u32,
    /// The name of the preset it was laid out with, if that preset still exists.
    preset: Option<String>,
    queued: bool,
    /// When it was last exported; none while it never was.
    exported_at: Option<i64>,
}

/// Refuses anything but a print of the user's own making: a missing one answers 404, one that was
/// sent to them that it cannot be changed or sent on.
pub(crate) async fn own(state: &AppState, user_id: i64, id: i64) -> AppResult<()> {
    let received = sqlx::query_scalar!(
        "SELECT received FROM prints WHERE id = ? AND user_id = ?",
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if received.is_some() {
        return Err(AppError::bad("A print sent to you cannot be changed"));
    }
    Ok(())
}

/// Refuses a print that waits for the user's answer: nothing is exported, queued or marked before
/// they accept it. A missing one answers 404.
pub(crate) async fn answered(state: &AppState, user_id: i64, id: i64) -> AppResult<()> {
    let received = sqlx::query_scalar!(
        "SELECT received FROM prints WHERE id = ? AND user_id = ?",
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if received.as_deref() == Some("waiting") {
        return Err(AppError::bad("Accept the print first"));
    }
    Ok(())
}

/// The other users a print can be sent to, and what each did with it.
#[utoipa::path(get, path = "/api/prints/{id}/recipients", params(("id" = i64, Path)), responses((status = OK, body = [Recipient])))]
pub async fn recipients(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<Recipient>>> {
    own(&state, session.user_id, id).await?;
    let rows = sqlx::query!(
        r#"SELECT u.id AS "id!", u.username,
                  EXISTS (SELECT 1 FROM prints p WHERE p.sent_from = ?1 AND p.user_id = u.id
                          AND p.received = 'waiting') AS "waiting!: bool",
                  EXISTS (SELECT 1 FROM refused_prints r WHERE r.print_id = ?1 AND r.user_id = u.id)
                      AS "refused!: bool",
                  EXISTS (SELECT 1 FROM prints p WHERE p.sent_from = ?1 AND p.user_id = u.id
                          AND p.received = 'accepted') AS "accepted!: bool"
           FROM users u WHERE u.id <> ?2 ORDER BY u.username COLLATE NOCASE"#,
        id,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|r| Recipient {
                id: r.id,
                username: r.username,
                // The last sending wins: a new one clears a refusal, and follows an accepted one.
                state: if r.waiting {
                    Some(SendState::Waiting)
                } else if r.refused {
                    Some(SendState::Refused)
                } else if r.accepted {
                    Some(SendState::Accepted)
                } else {
                    None
                },
            })
            .collect(),
    ))
}

/// Sends a print to another user, as it is saved now. A copy they have not answered yet is
/// replaced; one they accepted stays theirs. Refused while a card has no art to print.
#[utoipa::path(post, path = "/api/prints/{id}/send", params(("id" = i64, Path)), request_body = SendTo, responses((status = OK, body = [Recipient])))]
pub async fn send(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(to): Json<SendTo>,
) -> AppResult<Json<Vec<Recipient>>> {
    own(&state, session.user_id, id).await?;
    if to.user_id == session.user_id {
        return Err(AppError::bad("The print is already yours"));
    }
    sqlx::query_scalar!(r#"SELECT id AS "id!" FROM users WHERE id = ?"#, to.user_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let row = sqlx::query!(
        "SELECT name, preset_id, sheet, slots FROM prints WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let mut slots: Vec<Option<Slot>> = parse(&row.slots)?;
    export::printable(&state, &slots).await?;
    // The deck the slots came from is the sender's.
    for slot in slots.iter_mut().flatten() {
        slot.origin = None;
    }
    let (slots, at) = (json(&slots)?, now());
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query!(
        "DELETE FROM prints WHERE sent_from = ? AND user_id = ? AND received = 'waiting'",
        id,
        to.user_id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM refused_prints WHERE print_id = ? AND user_id = ?",
        id,
        to.user_id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "INSERT INTO prints (user_id, name, preset_id, sheet, slots, created_at, updated_at,
                             received, sent_by, sent_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)",
        to.user_id,
        row.name,
        row.preset_id,
        row.sheet,
        slots,
        at,
        at,
        session.user_id,
        id
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    recipients(State(state), axum::Extension(session), Path(id)).await
}

/// The prints others sent to the user: those waiting for an answer first, then the newest sent.
#[utoipa::path(get, path = "/api/received-prints", responses((status = OK, body = [ReceivedPrint])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<ReceivedPrint>>> {
    let rows = sqlx::query!(
        r#"SELECT p.id AS "id!", p.name, p.sheet, p.slots, p.created_at,
                  p.received = 'waiting' AS "waiting!: bool",
                  p.queued_at IS NOT NULL AS "queued!: bool",
                  (SELECT username FROM users WHERE id = p.sent_by) AS "from?: String",
                  (SELECT name FROM presets WHERE id = p.preset_id) AS "preset?: String",
                  p.exported_at
           FROM prints p WHERE p.user_id = ? AND p.received IS NOT NULL
           ORDER BY p.received = 'waiting' DESC, p.created_at DESC, p.id DESC"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    rows.into_iter()
        .map(|r| {
            let sheet: Sheet = parse(&r.sheet)?;
            let slots: Vec<Option<Slot>> = parse(&r.slots)?;
            Ok(ReceivedPrint {
                id: r.id,
                name: r.name,
                from: r.from,
                sent_at: r.created_at,
                waiting: r.waiting,
                sheets: sheets(slots.len(), &sheet),
                cards: slots.iter().flatten().count(),
                dpi: sheet.dpi,
                preset: r.preset,
                queued: r.queued,
                exported_at: r.exported_at,
            })
        })
        .collect::<AppResult<_>>()
        .map(Json)
}

/// Accepts a print sent to the user: it stays theirs and joins their print queue.
#[utoipa::path(post, path = "/api/received-prints/{id}/accept", params(("id" = i64, Path)), responses((status = OK, body = [ReceivedPrint])))]
pub async fn accept(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<ReceivedPrint>>> {
    let at = now_ms();
    let done = sqlx::query!(
        "UPDATE prints SET received = 'accepted', queued_at = ?
         WHERE id = ? AND user_id = ? AND received = 'waiting'",
        at,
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

/// Refuses a print sent to the user: the copy goes, and its sender sees it was refused.
#[utoipa::path(post, path = "/api/received-prints/{id}/refuse", params(("id" = i64, Path)), responses((status = OK, body = Removed)))]
pub async fn refuse(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Removed>> {
    let mut tx = crate::db::begin(&state.db).await?;
    let gone = sqlx::query!(
        "DELETE FROM prints WHERE id = ? AND user_id = ? AND received = 'waiting'
         RETURNING sent_from",
        id,
        session.user_id
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    if let Some(print) = gone.sent_from {
        sqlx::query!(
            "INSERT OR IGNORE INTO refused_prints (print_id, user_id) VALUES (?, ?)",
            print,
            session.user_id
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(Removed { removed: true }))
}
