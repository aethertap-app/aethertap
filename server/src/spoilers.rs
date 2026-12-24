//! The spoilers panel on Home: the newest cards spoiled for sets not out yet, when each was first
//! seen, and the moment each account last looked.

use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::outside::{Freshness, Request, Source};
use crate::scryfall::{self, CardView};
use crate::time::now;

/// How long a spoiler answer is kept: Scryfall spoils a few cards at a time, not minute by minute.
const SPOILER_LIFETIME: Duration = Duration::from_hours(6);
/// How many spoilers the answer holds: the newest spoiled first.
const LIMIT: usize = 60;

/// One spoiled card, and the moment Aethertap first saw it in the spoiler search.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Spoiler {
    card: CardView,
    /// When Aethertap first saw the card spoiled, in the seconds the other tables keep.
    first_seen: String,
}

/// The spoilers Home lists, in Scryfall's order, and the moment this account last looked.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Spoilers {
    cards: Vec<Spoiler>,
    /// When this account last opened Home; none before the first time.
    seen_at: Option<String>,
}

/// The newest cards spoiled for sets not out yet, newest spoiled first. Every card the search
/// answers is recorded as seen now, so a card keeps its first sighting however often the search
/// answers it; the panel lists the first `LIMIT`.
#[utoipa::path(
    get,
    path = "/api/spoilers",
    responses((status = OK, body = Spoilers))
)]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Spoilers>> {
    let url = reqwest::Url::parse_with_params(
        &format!("{}/cards/search", scryfall::API),
        &[
            ("q", "date>today not:reprint"),
            ("unique", "cards"),
            ("order", "spoiled"),
            ("dir", "desc"),
            ("page", "1"),
        ],
    )
    .map_err(|e| AppError::Internal(e.to_string()))?;
    let answer = match state
        .outside
        .json(
            Request::get(Source::Scryfall, url.as_str(), SPOILER_LIFETIME),
            Freshness::Page,
        )
        .await
    {
        // Scryfall answers 404 when a search finds nothing: no spoilers, not an error.
        Err(AppError::Outside { status: 404, .. }) => Value::Null,
        other => other?,
    };
    let found = answer
        .get("data")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |a| a.iter().map(scryfall::view).collect());
    let at = now().to_string();
    // The first sightings of every card the search answers, in one read; the cards not among them
    // are new, and are inserted in one transaction, which is skipped when there are none.
    let ids: Vec<String> = found.iter().map(|c| c.id.clone()).collect();
    let ids = serde_json::to_string(&ids).map_err(|e| AppError::Internal(e.to_string()))?;
    let rows = sqlx::query!(
        "SELECT card_id, first_seen FROM spoilers WHERE card_id IN (SELECT value FROM json_each(?))",
        ids
    )
    .fetch_all(&state.db)
    .await?;
    let mut first_seen: std::collections::HashMap<String, String> = rows
        .into_iter()
        .map(|r| (r.card_id, r.first_seen))
        .collect();
    let fresh: Vec<&CardView> = found
        .iter()
        .filter(|c| !first_seen.contains_key(&c.id))
        .collect();
    if !fresh.is_empty() {
        let mut tx = crate::db::begin(&state.db).await?;
        for card in &fresh {
            sqlx::query!(
                "INSERT OR IGNORE INTO spoilers (card_id, first_seen) VALUES (?, ?)",
                card.id,
                at
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        for card in fresh {
            first_seen.insert(card.id.clone(), at.clone());
        }
    }
    let mut cards = Vec::with_capacity(LIMIT);
    for card in found.into_iter().take(LIMIT) {
        // Read, not taken: a search that lists the same card twice simply lists it twice.
        let Some(first_seen) = first_seen.get(&card.id).cloned() else {
            return Err(AppError::Internal(
                "a card the search answered has no first sighting".to_owned(),
            ));
        };
        cards.push(Spoiler { card, first_seen });
    }
    let row = sqlx::query!(
        "SELECT spoilers_seen_at FROM users WHERE id = ?",
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?;
    Ok(Json(Spoilers {
        cards,
        seen_at: row.and_then(|r| r.spoilers_seen_at),
    }))
}

/// Marks every spoiler seen for this account: from now on Home marks as New only what appeared
/// after this moment, and a first-ever look is over.
#[utoipa::path(
    post,
    path = "/api/spoilers/seen",
    responses((status = NO_CONTENT))
)]
pub async fn seen(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<StatusCode> {
    sqlx::query!(
        "UPDATE users SET spoilers_seen_at = ? WHERE id = ?",
        now().to_string(),
        session.user_id
    )
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
