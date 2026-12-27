//! Games: what setting a game up needs from the server, and nothing more. A game lives on the
//! device; the one thing asked of the server is every deck of every user, by name and commander
//! only: the cards of a deck are never shown for a game.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jiff::{Timestamp, tz::TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult, checked_name};
use crate::scryfall;
use crate::time::{now, now_ms, zone};

#[derive(Serialize, utoipa::ToSchema)]
pub struct GameDeck {
    user_id: i64,
    /// The deck's owner's username.
    username: String,
    deck_id: i64,
    name: String,
    format: Option<String>,
    /// The commanders' names in board order, one per card; empty for none. Partners sit apart.
    commanders: Vec<String>,
    /// The first commander's art crop, through `/img`: the deck's own chosen art winning first,
    /// then the first commander's Scryfall art; null for none.
    art: Option<String>,
}

/// One commander card of a deck, as the list needs it.
struct CommanderCard {
    name: String,
    data: String,
}

/// Every deck a seat may name: every deck of every user, by user id then deck
/// name, with its commanders and nothing of the cards.
/// Any signed-in user reads it; the default deny keeps the signed out out.
#[utoipa::path(
    get,
    path = "/api/games/decks",
    responses((status = OK, body = [GameDeck]))
)]
pub async fn list(
    State(state): State<AppState>,
    // Every deck comes now, of whoever owns it. The session stays only for the gate's default
    // deny, which keeps the signed out out; its hold handling asks nothing of this handler.
    axum::Extension(_session): axum::Extension<Session>,
) -> AppResult<Json<Vec<GameDeck>>> {
    let decks = sqlx::query!(
        r#"SELECT d.user_id AS "user_id!", u.username AS username, d.id AS "deck_id!",
                  d.name, d.format, d.cover
           FROM decks d JOIN users u ON u.id = d.user_id
           ORDER BY d.user_id, d.name"#
    )
    .fetch_all(&state.db)
    .await?;
    let commanders = sqlx::query!(
        r#"SELECT dc.deck_id AS "deck_id!", c.name AS card_name, c.data AS card_data
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.board = 'commander'
           ORDER BY dc.deck_id, dc.position"#
    )
    .fetch_all(&state.db)
    .await?;
    let mut by_deck: HashMap<i64, Vec<CommanderCard>> = HashMap::new();
    for c in commanders {
        by_deck.entry(c.deck_id).or_default().push(CommanderCard {
            name: c.card_name,
            data: c.card_data,
        });
    }
    let list = decks
        .into_iter()
        .map(|d| {
            let cards = by_deck.remove(&d.deck_id).unwrap_or_default();
            let commanders: Vec<String> = cards.iter().map(|c| c.name.clone()).collect();
            // The deck's own chosen art wins, as on deck covers; else the first commander's
            // Scryfall art.
            let art = d.cover.clone().or_else(|| {
                cards.first().and_then(|c| {
                    serde_json::from_str::<Value>(&c.data)
                        .ok()
                        .and_then(|v| scryfall::art(&v))
                })
            });
            GameDeck {
                user_id: d.user_id,
                username: d.username,
                deck_id: d.deck_id,
                name: d.name,
                format: d.format,
                commanders,
                art,
            }
        })
        .collect();
    Ok(Json(list))
}

/// The formats a game may hold, as the New game screen offers them.
const FORMATS: &[&str] = &["none", "commander", "standard"];
/// The ways a seat may go out, as the device records them.
const OUT_BY: &[&str] = &["life", "poison", "damage", "forfeit"];
/// The seat layout keys the app offers and keeps, as the New game screen's LAYOUTS, the two the
/// picker no longer offers included so stored games still load.
const LAYOUT_KEYS: &[&str] = &[
    "two-facing",
    "two-sides",
    "three-open-bl",
    "three-open-br",
    "three-end-bottom",
    "three-open-tl",
    "three-open-tr",
    "three-end",
    "three-sides",
    "four-ends",
    "four-sides",
    "five-end-bottom",
    "five-open-bl",
    "five-open-br",
    "five-end",
    "five-open-tl",
    "five-open-tr",
    "five-ends",
    "six-sides",
    "six-ends",
];
/// A seat's name, as every other name here, is 1 to this many characters.
const NAME_MAX: usize = 32;
/// The most and fewest seats a game holds.
const MIN_SEATS: usize = 2;
const MAX_SEATS: usize = 6;
/// The counter kinds a seat may carry, as the device's `COUNTER_KINDS`.
const COUNTER_KINDS: &[&str] = &[
    "poison",
    "tax",
    "energy",
    "experience",
    "rad",
    "treasure",
    "food",
    "clue",
    "blood",
    "oil",
    "acorn",
    "shield",
    "stun",
    "custom",
];
/// The most counters a seat carries, and the most characters its custom one's name holds.
const COUNTERS_MAX: usize = 16;
const COUNTER_NAME_MAX: usize = 16;

/// One counter a seat carries, as the device keeps it: its kind, the custom one's name, and its
/// value. Poison and commander tax sit here too, their values kept with the seat's poison and
/// tax fields on the device.
#[derive(Deserialize, Serialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SeatCounter {
    kind: String,
    name: String,
    value: i64,
}

/// One seat of a finished game as the device sends it: who sits it, the name as it was, the deck
/// and commanders as they were, and the counters it ended on.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewGameSeat {
    user: Option<i64>,
    /// Whether a guest sat here: someone with no account, known only by the name.
    #[serde(default)]
    guest: bool,
    /// How devices named a guest while guests were saved players; any id here means a guest. Kept
    /// so a finished game still waiting on a device can be sent.
    #[serde(default)]
    player: Option<i64>,
    name: String,
    deck: Option<i64>,
    deck_name: Option<String>,
    commanders: Vec<String>,
    life: i64,
    poison: i64,
    out: bool,
    /// How the seat went out: `life`, `poison`, `damage` or `forfeit`; nothing for a seat not
    /// out, and for games sent before this was kept.
    out_by: Option<String>,
    /// The counters the seat carried, with their final values; empty for a game sent before
    /// they were kept.
    #[serde(default)]
    counters: Vec<SeatCounter>,
    /// The time the seat spent on its turns, in ms; 0 for a game sent before it was kept.
    #[serde(default)]
    time_ms: i64,
}

/// A finished game as the device sends it, to be kept once it ends.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewGame {
    /// The device's own game id; sent again, it is the same game, not a new one.
    device_id: String,
    format: String,
    starting_life: i64,
    layout: String,
    started_at: i64,
    ended_at: i64,
    turns: i64,
    /// The winning seat's number, or nothing for a draw.
    winner: Option<i64>,
    /// The seat the game started from (the device's `first`), or nothing for a game sent without
    /// it; games without it are left out of the started figure.
    first_seat: Option<i64>,
    seats: Vec<NewGameSeat>,
}

/// One seat of a saved game, as the list answers it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct GameSeat {
    seat: i64,
    user: Option<i64>,
    name: String,
    deck: Option<i64>,
    deck_name: Option<String>,
    commanders: Vec<String>,
    life: i64,
    poison: i64,
    out: bool,
    /// How the seat went out; nothing for a seat not out.
    out_by: Option<String>,
    /// The counters the seat carried, with their final values; empty for a game kept before
    /// they were kept.
    counters: Vec<SeatCounter>,
    /// The time the seat spent on its turns, in ms; 0 for a game kept before it was kept.
    time_ms: i64,
}

/// A saved game with its seats, as the save answers it and the list carries them.
#[derive(Serialize, utoipa::ToSchema)]
pub struct SavedGame {
    id: i64,
    device_id: String,
    format: String,
    starting_life: i64,
    layout: String,
    started_at: i64,
    ended_at: i64,
    turns: i64,
    winner: Option<i64>,
    /// The host's username; nothing when that user is gone.
    host: Option<String>,
    /// Whether the signed-in user may delete this game: the host, or an admin.
    can_delete: bool,
    seats: Vec<GameSeat>,
}

/// A game's id is the UUID its device made, in the usual 36 characters.
fn checked_id(id: &str) -> AppResult<()> {
    let uuid = id.len() == 36
        && id.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    if uuid {
        Ok(())
    } else {
        Err(AppError::bad("That is not a game the server can read"))
    }
}

/// The checks a sent game passes before anything is written: a UUID, 2 to 6 seats, a known format and
/// layout key, the winner a seat number or nothing, and each name 1 to 32 characters.
fn checked(body: &NewGame) -> AppResult<()> {
    checked_id(&body.device_id)?;
    if body.seats.len() < MIN_SEATS || body.seats.len() > MAX_SEATS {
        return Err(AppError::bad("A game holds 2 to 6 seats"));
    }
    if !FORMATS.contains(&body.format.as_str()) {
        return Err(AppError::bad("Unknown format"));
    }
    if !LAYOUT_KEYS.contains(&body.layout.as_str()) {
        return Err(AppError::bad("Unknown layout"));
    }
    if let Some(winner) = body.winner {
        // The winner is one of the seats at this table: 0 through seats.len() - 1.
        match usize::try_from(winner) {
            Ok(seat) if seat < body.seats.len() => {}
            _ => return Err(AppError::bad("That is not a seat at this table")),
        }
    }
    if let Some(first) = body.first_seat {
        // The seat the game started from is one of the seats at this table.
        match usize::try_from(first) {
            Ok(seat) if seat < body.seats.len() => {}
            _ => return Err(AppError::bad("That is not a seat at this table")),
        }
    }
    for seat in &body.seats {
        checked_name(&seat.name, NAME_MAX)?;
        // How a seat went out is one of the four ways, or nothing.
        if let Some(out_by) = &seat.out_by
            && !OUT_BY.contains(&out_by.as_str())
        {
            return Err(AppError::bad("Unknown way of going out"));
        }
        // The counters a seat carries: at most COUNTERS_MAX, each of a known kind, with a name
        // of at most COUNTER_NAME_MAX characters and a value of 0 or more.
        if seat.counters.len() > COUNTERS_MAX {
            return Err(AppError::bad(format!(
                "A seat carries at most {COUNTERS_MAX} counters"
            )));
        }
        if seat.time_ms < 0 {
            return Err(AppError::bad("Turn time cannot be negative"));
        }
        for counter in &seat.counters {
            if !COUNTER_KINDS.contains(&counter.kind.as_str()) {
                return Err(AppError::bad("Unknown counter"));
            }
            if counter.name.chars().count() > COUNTER_NAME_MAX {
                return Err(AppError::bad(format!(
                    "A counter name must be at most {COUNTER_NAME_MAX} characters"
                )));
            }
            if counter.value < 0 {
                return Err(AppError::bad("A counter cannot be negative"));
            }
        }
    }
    Ok(())
}

/// Settles what a seat names: a user or deck that no longer exists is kept with that
/// id as nothing, the name and the deck name staying as for a later delete. A seat may name any
/// deck that exists, whoever sits the seat, a guest included; a deck that is gone is dropped from
/// the seat the same way a deleted deck is, and the save does not fail.
async fn resolve_refs(state: &AppState, body: &mut NewGame) -> AppResult<()> {
    for seat in &mut body.seats {
        // The deck is settled first, while the seat still names its user.
        if let Some(deck) = seat.deck {
            let known = sqlx::query!("SELECT id FROM decks WHERE id = ?", deck)
                .fetch_optional(&state.db)
                .await?
                .is_some();
            if !known {
                seat.deck = None;
            }
        }
        if let Some(user) = seat.user {
            let known = sqlx::query_scalar!("SELECT id FROM users WHERE id = ?", user)
                .fetch_optional(&state.db)
                .await?
                .is_some();
            if !known {
                seat.user = None;
            }
        }
    }
    Ok(())
}

/// One saved game with its seats, and whether the signed-in user may delete it.
async fn load(state: &AppState, id: i64, session: &Session) -> AppResult<SavedGame> {
    load_all(state, &[id], session)
        .await?
        .pop()
        .ok_or(AppError::NotFound)
}

/// Saved games with their seats, newest ended first, in two queries however many there are.
async fn load_all(state: &AppState, ids: &[i64], session: &Session) -> AppResult<Vec<SavedGame>> {
    let ids = serde_json::to_string(ids).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut seats: HashMap<i64, Vec<GameSeat>> = HashMap::new();
    for r in sqlx::query!(
        r#"SELECT game, seat, user, name, deck, deck_name, commanders, life, poison, out, out_by,
                  counters, time_ms
           FROM game_seats WHERE game IN (SELECT value FROM json_each(?)) ORDER BY game, seat"#,
        ids
    )
    .fetch_all(&state.db)
    .await?
    {
        // A commanders value that cannot be read is an empty list; the seat still names itself.
        // The same goes for a counters value that cannot be read.
        let commanders = serde_json::from_str::<Vec<String>>(&r.commanders).unwrap_or_default();
        let counters = serde_json::from_str::<Vec<SeatCounter>>(&r.counters).unwrap_or_default();
        seats.entry(r.game).or_default().push(GameSeat {
            seat: r.seat,
            user: r.user,
            name: r.name,
            deck: r.deck,
            deck_name: r.deck_name,
            commanders,
            life: r.life,
            poison: r.poison,
            out: r.out != 0,
            out_by: r.out_by,
            counters,
            time_ms: r.time_ms,
        });
    }
    let games = sqlx::query!(
        r#"SELECT g.id AS "id!", g.device_id, g.format, g.starting_life, g.layout, g.started_at,
                  g.ended_at, g.turns, g.winner, g.host, u.username AS host_name
           FROM games g LEFT JOIN users u ON u.id = g.host
           WHERE g.id IN (SELECT value FROM json_each(?)) ORDER BY g.ended_at DESC"#,
        ids
    )
    .fetch_all(&state.db)
    .await?;
    Ok(games
        .into_iter()
        .map(|row| SavedGame {
            id: row.id,
            device_id: row.device_id,
            format: row.format,
            starting_life: row.starting_life,
            layout: row.layout,
            started_at: row.started_at,
            ended_at: row.ended_at,
            turns: row.turns,
            winner: row.winner,
            host: row.host_name,
            can_delete: row.host == Some(session.user_id) || session.is_admin,
            seats: seats.remove(&row.id).unwrap_or_default(),
        })
        .collect())
}

/// Saves a finished game sent from the device. Sending the same device game id again answers the
/// saved game and saves nothing new, the retry after a lost answer. The host is the session's user.
#[utoipa::path(
    post,
    path = "/api/games",
    request_body = NewGame,
    responses((status = OK, body = SavedGame))
)]
pub async fn save(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(mut body): Json<NewGame>,
) -> AppResult<Json<SavedGame>> {
    checked(&body)?;
    store_finished(&state, &mut body, session.user_id, &session)
        .await
        .map(Json)
}

/// What each seat's answer starts at, read after `resolve_refs` settles the ids of deleted users:
/// the host's own seat counts at once, and so does a seat with no user to answer for it, a guest
/// or an unclaimed one; a seat of any other user waits for that user.
fn starting_answers(body: &NewGame, host: i64) -> Vec<&str> {
    body.seats
        .iter()
        .map(|seat| match seat.user {
            Some(user) if user != host => "waiting",
            _ => "accepted",
        })
        .collect()
}

/// A device id recorded closed with no saved game under it was discarded: a game sent under it
/// does not come back, and nothing is saved. A game already saved under it is still answered,
/// the retry after a lost answer.
async fn check_discarded(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    device_id: &str,
) -> AppResult<()> {
    let discarded = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM closed_live_games WHERE device_id = ?)
                 AND NOT EXISTS (SELECT 1 FROM games WHERE device_id = ?) AS "discarded!: bool""#,
        device_id,
        device_id
    )
    .fetch_one(&mut **tx)
    .await?;
    if discarded {
        return Err(AppError::Gone);
    }
    Ok(())
}

/// Saves a finished game under `host`, the user it is kept as hosted by, which is the session's
/// user for a game saved from the device and the live game's host for one ended from the server.
/// The host's seat, and every seat with no user, start accepted; every other seat starts waiting
/// for its user to accept or discard it. Saving ends the live game of the same device id in the
/// same transaction and records its id closed, so a device still showing the game cannot put it
/// back. A device id recorded closed with no saved game under it was discarded: a game sent under
/// it answers 410 Gone and saves nothing. Sending the same device game id again answers the saved
/// game and saves nothing new.
async fn store_finished(
    state: &AppState,
    body: &mut NewGame,
    host: i64,
    session: &Session,
) -> AppResult<SavedGame> {
    // Whether each seat was unclaimed as the device sent it, read before resolve_refs settles the
    // ids of deleted rows to nothing: a guest gone from the instance after the game still counts
    // by name, a seat that was never claimed does not.
    let unclaimed: Vec<i64> = body
        .seats
        .iter()
        .map(|seat| i64::from(seat.user.is_none() && !seat.guest && seat.player.is_none()))
        .collect();
    resolve_refs(state, body).await?;
    let answers = starting_answers(body, host);
    let mut tx = crate::db::begin(&state.db).await?;
    // A device id is its host's alone, live or saved; anyone else is told the game does not exist.
    let anothers = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM live_games WHERE device_id = ? AND host <> ?)
               OR EXISTS (SELECT 1 FROM games WHERE device_id = ? AND host IS NOT ?) AS "anothers!: bool""#,
        body.device_id,
        host,
        body.device_id,
        host
    )
    .fetch_one(&mut *tx)
    .await?;
    if anothers {
        return Err(AppError::NotFound);
    }
    // A discarded game does not come back: it answers 410 Gone and saves nothing.
    check_discarded(&mut tx, &body.device_id).await?;
    // Saving a finished game ends its live game too, in the same transaction: the game is kept
    // once it ends, so it is not kept live any more, and its device id is recorded closed.
    sqlx::query!("DELETE FROM live_games WHERE device_id = ?", body.device_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query!(
        "INSERT OR IGNORE INTO closed_live_games (device_id, closed_at) VALUES (?, ?)",
        body.device_id,
        now_ms()
    )
    .execute(&mut *tx)
    .await?;
    // A game already saved under this device id is answered as it is; the insert saves nothing new.
    let fresh = sqlx::query!(
        r#"INSERT INTO games (device_id, host, format, starting_life, layout, started_at, ended_at,
                              turns, winner, first_seat, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id) DO NOTHING
           RETURNING id AS "id!""#,
        body.device_id,
        host,
        body.format,
        body.starting_life,
        body.layout,
        body.started_at,
        body.ended_at,
        body.turns,
        body.winner,
        body.first_seat,
        now()
    )
    .fetch_optional(&mut *tx)
    .await?;
    let game_id = match fresh {
        Some(row) => {
            for (i, seat) in body.seats.iter().enumerate() {
                let commanders = serde_json::to_string(&seat.commanders)
                    .map_err(|e| AppError::Internal(e.to_string()))?;
                let counters = serde_json::to_string(&seat.counters)
                    .map_err(|e| AppError::Internal(e.to_string()))?;
                let seat_no = i64::try_from(i).map_err(|e| AppError::Internal(e.to_string()))?;
                sqlx::query!(
                    r#"INSERT INTO game_seats (game, seat, user, name, deck, deck_name,
                                               commanders, life, poison, out, out_by, counters,
                                               time_ms, unclaimed, answer)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
                    row.id,
                    seat_no,
                    seat.user,
                    seat.name,
                    seat.deck,
                    seat.deck_name,
                    commanders,
                    seat.life,
                    seat.poison,
                    i64::from(seat.out),
                    seat.out_by,
                    counters,
                    seat.time_ms,
                    unclaimed[i],
                    answers[i]
                )
                .execute(&mut *tx)
                .await?;
            }
            row.id
        }
        None => {
            sqlx::query_scalar!("SELECT id FROM games WHERE device_id = ?", body.device_id)
                .fetch_one(&mut *tx)
                .await?
        }
    };
    tx.commit().await?;
    load(state, game_id, session).await
}

/// The games the signed-in user hosted, or sits an accepted seat of, newest ended first, with
/// their seats. A seat still waiting for its user is not the user's game yet.
#[utoipa::path(
    get,
    path = "/api/games",
    responses((status = OK, body = [SavedGame]))
)]
pub async fn history(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<SavedGame>>> {
    let ids = sqlx::query_scalar!(
        r#"SELECT g.id AS "id!" FROM games g
           WHERE g.host = ?
              OR EXISTS (SELECT 1 FROM game_seats gs WHERE gs.game = g.id AND gs.user = ?
                         AND gs.answer = 'accepted')
           ORDER BY g.ended_at DESC"#,
        session.user_id,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(load_all(&state, &ids, &session).await?))
}

/// The games a seat of the signed-in user is still waiting on, newest ended first, as the save
/// answers them: the games another user saved that wait for this user to accept or discard them.
#[utoipa::path(
    get,
    path = "/api/games/waiting",
    responses((status = OK, body = [SavedGame]))
)]
pub async fn waiting(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<SavedGame>>> {
    let ids = sqlx::query_scalar!(
        r#"SELECT g.id AS "id!" FROM games g
           WHERE EXISTS (SELECT 1 FROM game_seats gs WHERE gs.game = g.id AND gs.user = ?
                         AND gs.answer = 'waiting')
           ORDER BY g.ended_at DESC"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(load_all(&state, &ids, &session).await?))
}

/// The games to answer and the answer to give them, as the device sends it.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AnswerBody {
    /// The games to answer, by their id.
    games: Vec<i64>,
    /// Whether a waiting seat of the signed-in user's in those games is accepted or discarded.
    accept: bool,
}

/// Answers the games the signed-in user waits on: a listed game holding a waiting seat of theirs
/// takes the answer, and everything else in the list, an unknown game, a game of others or one
/// already answered, is left alone and still answers no content, so a repeat is harmless and
/// nothing is leaked. An admin gets no extra say here.
#[utoipa::path(
    post,
    path = "/api/games/answer",
    request_body = AnswerBody,
    responses((status = NO_CONTENT))
)]
pub async fn answer(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<AnswerBody>,
) -> AppResult<StatusCode> {
    let ids = serde_json::to_string(&body.games).map_err(|e| AppError::Internal(e.to_string()))?;
    let answer = if body.accept { "accepted" } else { "discarded" };
    // One statement, so every seat it answers is answered or none is.
    sqlx::query!(
        r#"UPDATE game_seats SET answer = ?
           WHERE user = ? AND answer = 'waiting'
             AND game IN (SELECT value FROM json_each(?))"#,
        answer,
        session.user_id,
        ids
    )
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// One line of a statistics answer: a deck's or commander's name as it was at the table, the games
/// played with it, and the games won with it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct StatRow {
    name: String,
    games: i64,
    wins: i64,
    /// The art crop of the (first) commander's card, found by name among the kept cards; nothing
    /// for a deck's row or a card not kept.
    art: Option<String>,
    /// The format of the newest game played with this deck; nothing on a commander's row.
    format: Option<String>,
}
/// One month with games in a statistics answer: its `YYYY-MM` key by the moment the game ended,
/// in UTC, the games played in it and the games won.
#[derive(Serialize, utoipa::ToSchema)]
pub struct MonthRow {
    month: String,
    games: i64,
    wins: i64,
}
/// The current run over the newest games: `win` for a run of wins, `loss` for a run of losses.
/// A draw ends a run, so a newest game drawn leaves the run nothing.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Streak {
    kind: String,
    count: i64,
}
/// The games the user started: how many they started and how many of them they won. Games sent
/// without the seat they started from are left out of both.
#[derive(Serialize, utoipa::ToSchema)]
pub struct FirstRecord {
    games: i64,
    wins: i64,
}
/// How the user went out in the games they did not win: the counts by the way each seat ended;
/// a seat of an older game with no way kept counts as unknown.
#[derive(Serialize, utoipa::ToSchema)]
pub struct OutByRecord {
    life: i64,
    poison: i64,
    damage: i64,
    forfeit: i64,
    unknown: i64,
}
/// One head to head line: an opponent, or an opposing commander, the games played against them,
/// the user's wins and theirs.
#[derive(Serialize, utoipa::ToSchema)]
pub struct HeadToHead {
    name: String,
    games: i64,
    my_wins: i64,
    their_wins: i64,
    /// The art crop of the commander's card, found by name among the kept cards; nothing on an
    /// opponent's line.
    art: Option<String>,
}
/// The statistics the signed-in user's seats add up to: the games, wins and draws, the same by
/// deck and by commander, the months with games, the current run, the games started, how the user
/// went out, the averages, and the head to head figures. The win rate is left to the page.
#[derive(Serialize, utoipa::ToSchema)]
pub struct GameStats {
    games: i64,
    wins: i64,
    draws: i64,
    by_deck: Vec<StatRow>,
    by_commander: Vec<StatRow>,
    /// The months with games, oldest first.
    by_month: Vec<MonthRow>,
    /// The current run over the newest games, or nothing when the newest is a draw or none played.
    streak: Option<Streak>,
    /// The games the user started, and the wins in them.
    first: FirstRecord,
    /// How the user went out in the games they did not win.
    out_by: OutByRecord,
    /// The average length in minutes and the average turns over the user's games.
    average_minutes: i64,
    average_turns: i64,
    /// The opponents met most, head to head; the ten met most.
    opponents: Vec<HeadToHead>,
    /// The opposing commanders faced most, head to head; the ten faced most.
    against_commanders: Vec<HeadToHead>,
}
/// A deck's record: the games it was played in, and the games won with it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct DeckRecord {
    games: i64,
    wins: i64,
}
/// The most opponents a statistics answers.
const OPPONENTS_SHOWN: usize = 10;
/// One seat of every game a statistics counts, as it is read from the seats of those games, with
/// the moments, turns and the starting seat of its game.
struct StatSeat {
    game: i64,
    winner: Option<i64>,
    seat: i64,
    user: Option<i64>,
    name: String,
    deck_name: Option<String>,
    commanders: String,
    /// The game's format, so a deck row can carry the format the newest game with it was played in.
    format: String,
    out: bool,
    out_by: Option<String>,
    /// Whether the seat was unclaimed when the game was played; only those seats are left out of
    /// the statistics, so a guest deleted since the game still counts by name.
    unclaimed: bool,
    started_at: i64,
    ended_at: i64,
    turns: i64,
    first_seat: Option<i64>,
}
/// Every seat of every game the given user sits an accepted seat of, each game's seats together in
/// seat order: the seats of a game whose own seat the user has not accepted are left out, and the
/// seats beside a counted one are its opponents whatever their answer. Only the signed-in user's
/// own statistics are read this way.
async fn stat_seats(state: &AppState, user: i64) -> AppResult<Vec<StatSeat>> {
    Ok(sqlx::query!(
        r#"SELECT g.id AS "game!", g.winner, g.started_at, g.ended_at, g.turns, g.first_seat,
                  gs.seat, gs.user, gs.name, gs.deck_name, gs.commanders, gs.out, gs.out_by,
                  gs.unclaimed AS "unclaimed: bool", g.format AS "format!"
           FROM games g JOIN game_seats gs ON gs.game = g.id
           WHERE EXISTS (SELECT 1 FROM game_seats mine
                         WHERE mine.game = g.id AND mine.user = ?
                           AND mine.answer = 'accepted')
           ORDER BY g.id, gs.seat"#,
        user
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| StatSeat {
        game: r.game,
        winner: r.winner,
        seat: r.seat,
        user: r.user,
        name: r.name,
        deck_name: r.deck_name,
        commanders: r.commanders,
        format: r.format,
        out: r.out != 0,
        out_by: r.out_by,
        unclaimed: r.unclaimed,
        started_at: r.started_at,
        ended_at: r.ended_at,
        turns: r.turns,
        first_seat: r.first_seat,
    })
    .collect())
}
/// The month key `YYYY-MM` a game counts in: the month and year its moment falls in, by the
/// zone's rules on that day, summer time included. A moment beyond any calendar's reach keeps
/// the far end of one; a game's moment always is within one.
fn month_key(seconds: i64, zone: &TimeZone) -> String {
    let ts = Timestamp::from_second(seconds).unwrap_or(if seconds.is_negative() {
        Timestamp::MIN
    } else {
        Timestamp::MAX
    });
    let zdt = ts.to_zoned_datetime(zone.clone());
    format!("{:04}-{:02}", zdt.year(), zdt.month())
}
/// Which game gave a deck its newest play: the moment it ended, the game's id and its format,
/// which is the format the deck's row answers.
struct NewestPlay {
    at: i64,
    id: i64,
    format: String,
}
/// A deck's running tally: the games and wins with it, and its newest play's format.
#[derive(Default)]
struct DeckTally {
    games: i64,
    wins: i64,
    newest: Option<NewestPlay>,
}
/// The running totals a statistics adds up, game by game, as the rows come in.
struct Totals {
    games: i64,
    wins: i64,
    draws: i64,
    /// Each map holds (games, wins) by name. The deck rows keep their newest play; the commander
    /// rows the first commander's own name, so the art is found by it and a name that holds
    /// " and " is never split.
    by_deck: HashMap<String, DeckTally>,
    by_commander: HashMap<String, (i64, i64, String)>,
    by_month: HashMap<String, (i64, i64)>,
    opponents: HashMap<String, (i64, i64, i64)>,
    against: HashMap<String, (i64, i64, i64)>,
    started: FirstRecord,
    out_by: OutByRecord,
    total_seconds: i64,
    total_turns: i64,
    /// What each game ended in for the user, with its moment: (ended at, won, drawn), for the run
    /// over the newest games.
    results: Vec<(i64, bool, bool)>,
}
/// Adds one game to the totals: `me` is the counted seat and `seats` the game's seats with `me`
/// among them; the seats beside it are its opponents.
fn count_game(totals: &mut Totals, me: &StatSeat, seats: &[StatSeat]) {
    totals.games += 1;
    let won = me.winner == Some(me.seat);
    let drawn = me.winner.is_none();
    if won {
        totals.wins += 1;
    } else if drawn {
        totals.draws += 1;
    }
    totals.results.push((me.ended_at, won, drawn));
    // The month the game ended in, by its moment in the server's zone.
    let month = totals
        .by_month
        .entry(month_key(me.ended_at, zone()))
        .or_default();
    month.0 += 1;
    if won {
        month.1 += 1;
    }
    // The games the user started, and the wins in them; a game without the seat it started
    // from is left out of the figure.
    if me.first_seat == Some(me.seat) {
        totals.started.games += 1;
        if won {
            totals.started.wins += 1;
        }
    }
    // How the user went out in a game they did not win.
    if !won && me.out {
        match me.out_by.as_deref() {
            Some("life") => totals.out_by.life += 1,
            Some("poison") => totals.out_by.poison += 1,
            Some("damage") => totals.out_by.damage += 1,
            Some("forfeit") => totals.out_by.forfeit += 1,
            // A seat of an older game with no way kept counts as unknown.
            _ => totals.out_by.unknown += 1,
        }
    }
    totals.total_seconds += (me.ended_at - me.started_at).max(0);
    totals.total_turns += me.turns;
    if let Some(name) = &me.deck_name {
        let tally = totals.by_deck.entry(name.clone()).or_default();
        tally.games += 1;
        if won {
            tally.wins += 1;
        }
        // The newest game with this deck names its format; an equal moment goes to the later
        // game, so the row never swings between two answers.
        let newer = tally
            .newest
            .as_ref()
            .is_none_or(|play| (me.ended_at, me.game) > (play.at, play.id));
        if newer {
            tally.newest = Some(NewestPlay {
                at: me.ended_at,
                id: me.game,
                format: me.format.clone(),
            });
        }
    }
    // A commanders value that cannot be read counts as no commander, as the seat does.
    let commanders = serde_json::from_str::<Vec<String>>(&me.commanders).unwrap_or_default();
    if !commanders.is_empty() {
        // The row is the partners joined, but the first commander's own name is kept with it, so
        // the art is found by that name and a name holding " and " is never split.
        let first = commanders[0].clone();
        let row = totals
            .by_commander
            .entry(commanders.join(" and "))
            .or_insert_with(|| (0, 0, first));
        row.0 += 1;
        if won {
            row.1 += 1;
        }
    }
    for other in seats.iter().filter(|s| s.seat != me.seat) {
        // Only an unclaimed seat is no opponent to count against; a seat whose guest was deleted
        // since the game was played still counts by name.
        if other.unclaimed {
            continue;
        }
        let their_won = other.winner == Some(other.seat);
        let row = totals.opponents.entry(other.name.clone()).or_default();
        row.0 += 1;
        if won {
            row.1 += 1;
        }
        if their_won {
            row.2 += 1;
        }
        // Each commander of an opponent's seat is faced in its own right; partners apart.
        let their_commanders =
            serde_json::from_str::<Vec<String>>(&other.commanders).unwrap_or_default();
        for commander in their_commanders {
            let row = totals.against.entry(commander).or_default();
            row.0 += 1;
            if won {
                row.1 += 1;
            }
            if their_won {
                row.2 += 1;
            }
        }
    }
}
/// The current run over the newest games: the newest outcome sets its kind, and the run counts
/// while the outcome holds; a draw ends a run, so a newest game drawn leaves none.
fn current_run(results: &mut [(i64, bool, bool)]) -> Option<Streak> {
    results.sort_by_key(|r| std::cmp::Reverse(r.0));
    results.first().and_then(|(_, won, drawn)| {
        if *drawn {
            return None;
        }
        let count = i64::try_from(
            results
                .iter()
                .take_while(|(_, w, d)| !*d && *w == *won)
                .count(),
        )
        .unwrap_or(i64::MAX);
        Some(Streak {
            kind: if *won { "win" } else { "loss" }.to_owned(),
            count,
        })
    })
}
/// Turns the totals into the answer: each list sorted by games then name, the opponents and the
/// commanders faced the ten first, the months oldest first, the run over the newest games, and
/// the averages rounded to the whole minute and turn. `arts` holds an art crop by the card name
/// it was found with.
fn finish(totals: Totals, arts: &HashMap<String, String>) -> GameStats {
    let Totals {
        games,
        wins,
        draws,
        by_deck,
        by_commander,
        by_month,
        opponents,
        against,
        started,
        out_by,
        total_seconds,
        total_turns,
        mut results,
    } = totals;
    let mut deck_rows: Vec<StatRow> = by_deck
        .into_iter()
        .map(|(name, tally)| StatRow {
            name,
            games: tally.games,
            wins: tally.wins,
            art: None,
            format: tally.newest.map(|newest| newest.format),
        })
        .collect();
    let mut commander_rows: Vec<StatRow> = by_commander
        .into_iter()
        .map(|(name, (games, wins, first))| StatRow {
            name,
            games,
            wins,
            art: arts.get(&first).cloned(),
            format: None,
        })
        .collect();
    let mut month_rows: Vec<MonthRow> = by_month
        .into_iter()
        .map(|(month, (games, wins))| MonthRow { month, games, wins })
        .collect();
    let mut opponent_rows: Vec<HeadToHead> = opponents
        .into_iter()
        .map(|(name, (games, my_wins, their_wins))| HeadToHead {
            name,
            games,
            my_wins,
            their_wins,
            art: None,
        })
        .collect();
    let mut against_rows: Vec<HeadToHead> = against
        .into_iter()
        .map(|(name, (games, my_wins, their_wins))| {
            let art = arts.get(&name).cloned();
            HeadToHead {
                name,
                games,
                my_wins,
                their_wins,
                art,
            }
        })
        .collect();
    for rows in [&mut deck_rows, &mut commander_rows] {
        rows.sort_by(|a, b| b.games.cmp(&a.games).then_with(|| a.name.cmp(&b.name)));
    }
    for rows in [&mut opponent_rows, &mut against_rows] {
        rows.sort_by(|a, b| b.games.cmp(&a.games).then_with(|| a.name.cmp(&b.name)));
    }
    opponent_rows.truncate(OPPONENTS_SHOWN);
    against_rows.truncate(OPPONENTS_SHOWN);
    month_rows.sort_by(|a, b| a.month.cmp(&b.month));
    let streak = current_run(&mut results);
    GameStats {
        games,
        wins,
        draws,
        by_deck: deck_rows,
        by_commander: commander_rows,
        by_month: month_rows,
        streak,
        first: started,
        out_by,
        // The averages are rounded to the whole minute and turn; no games is nothing to average.
        average_minutes: if games > 0 {
            (total_seconds / games + 30) / 60
        } else {
            0
        },
        average_turns: if games > 0 {
            (total_turns * 2 + games) / (games * 2)
        } else {
            0
        },
        opponents: opponent_rows,
        against_commanders: against_rows,
    }
}
/// Adds up the statistics over the seats of the games named here: the counted seat is the one
/// `mine` picks in each game, and the seats beside it are its opponents. `arts` answers a
/// commander card art crop by the name it was found with.
fn tally(
    rows: Vec<StatSeat>,
    mine: impl Fn(&StatSeat) -> bool,
    arts: &HashMap<String, String>,
) -> GameStats {
    let mut totals = Totals {
        games: 0,
        wins: 0,
        draws: 0,
        by_deck: HashMap::new(),
        by_commander: HashMap::new(),
        by_month: HashMap::new(),
        opponents: HashMap::new(),
        against: HashMap::new(),
        started: FirstRecord { games: 0, wins: 0 },
        out_by: OutByRecord {
            life: 0,
            poison: 0,
            damage: 0,
            forfeit: 0,
            unknown: 0,
        },
        total_seconds: 0,
        total_turns: 0,
        results: Vec::new(),
    };
    // The rows arrive by game then seat, so each game's seats come one after another.
    let mut rows = rows.into_iter().peekable();
    while let Some(row) = rows.next() {
        let mut seats = vec![row];
        while rows.peek().is_some_and(|r| r.game == seats[0].game) {
            if let Some(row) = rows.next() {
                seats.push(row);
            }
        }
        if let Some(me_at) = seats.iter().position(&mine) {
            count_game(&mut totals, &seats[me_at], &seats);
        }
    }
    finish(totals, arts)
}
/// The commander names the statistics's art is looked up by: every seated seat's commanders, so
/// a partner and an opposing commander are each found by their own name.
fn art_names(seats: &[StatSeat]) -> Vec<String> {
    let mut names = Vec::new();
    for seat in seats {
        // Only an unclaimed seat is no one's to look up, as above the figures.
        if seat.unclaimed {
            continue;
        }
        let commanders = serde_json::from_str::<Vec<String>>(&seat.commanders).unwrap_or_default();
        names.extend(commanders);
    }
    names
}
/// The art crop of each given card name among the kept cards, in one query; a name that matches
/// neither the whole name nor the front face of a two-faced card ("A // B") is left out, and the
/// network is never asked.
async fn commander_arts(
    db: &sqlx::SqlitePool,
    names: &[String],
) -> AppResult<HashMap<String, String>> {
    if names.is_empty() {
        return Ok(HashMap::new());
    }
    let names = serde_json::to_string(names).map_err(|e| AppError::Internal(e.to_string()))?;
    // The names only feed the lookup in the WHERE, never a column of the answer: sqlx reads
    // result column metadata in a way a json_each column does not answer.
    let rows = sqlx::query!(
        r#"SELECT c.name AS "name!", c.data AS "data!"
           FROM cards c
           WHERE c.name IN (SELECT value FROM json_each(?))
              OR (instr(c.name, ' // ') > 0
                  AND substr(c.name, 1, instr(c.name, ' // ') - 1)
                      IN (SELECT value FROM json_each(?)))"#,
        names,
        names
    )
    .fetch_all(db)
    .await?;
    let mut arts: HashMap<String, String> = HashMap::new();
    for r in rows {
        // A printing that cannot be read has no art.
        let Ok(card) = serde_json::from_str::<Value>(&r.data) else {
            continue;
        };
        let Some(art) = crate::scryfall::art(&card) else {
            continue;
        };
        // The art answers under the card's whole name and, for a two-faced card, under its front
        // face too, so a seat naming either is answered; the first printing found wins.
        arts.entry(r.name.clone()).or_insert_with(|| art.clone());
        if let Some(front) = r.name.split_once(" // ").map(|(front, _)| front.to_owned()) {
            arts.entry(front).or_insert(art);
        }
    }
    Ok(arts)
}
/// The signed-in user's own statistics, from the seats where they sat as a user. Another user's
/// statistics are never read this way, and a saved player's are not kept for a page of their own.
#[utoipa::path(
    get,
    path = "/api/games/stats",
    responses((status = OK, body = GameStats))
)]
pub async fn stats(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<GameStats>> {
    let rows = stat_seats(&state, session.user_id).await?;
    // One query for all the commander names' art, so no row asks the network or the database
    // twice.
    let arts = commander_arts(&state.db, &art_names(&rows)).await?;
    Ok(Json(tally(
        rows,
        |s| s.user == Some(session.user_id),
        &arts,
    )))
}
/// A deck's record for its owner alone: the games its accepted seats played it in, and the games
/// won with them. A seat still waiting or discarded counts nowhere. Anyone else is answered as if
/// the deck did not exist, as the deck itself is.
#[utoipa::path(
    get,
    path = "/api/decks/{id}/record",
    params(("id" = i64, Path)),
    responses((status = OK, body = DeckRecord))
)]
pub async fn deck_record(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<DeckRecord>> {
    let owner = sqlx::query_scalar!("SELECT user_id FROM decks WHERE id = ?", id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    if owner != session.user_id {
        return Err(AppError::NotFound);
    }
    let row = sqlx::query!(
        r#"SELECT COUNT(*) AS "games!",
                  COALESCE(SUM(CASE WHEN g.winner = gs.seat THEN 1 ELSE 0 END), 0) AS "wins!"
           FROM game_seats gs JOIN games g ON g.id = gs.game
           WHERE gs.deck = ? AND gs.answer = 'accepted'"#,
        id
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(DeckRecord {
        games: row.games,
        wins: row.wins,
    }))
}
/// Deletes a saved game. Only its host, or an admin, may; anyone else is answered as if the game
/// did not exist.
#[utoipa::path(
    delete,
    path = "/api/games/{id}",
    params(("id" = i64, Path)),
    responses((status = NO_CONTENT))
)]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    let row = sqlx::query!("SELECT host FROM games WHERE id = ?", id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    if row.host != Some(session.user_id) && !session.is_admin {
        return Err(AppError::NotFound);
    }
    sqlx::query!("DELETE FROM games WHERE id = ?", id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The most a live game's state may be, in bytes: a long Commander game's history can pass 64 KiB,
/// and a state past this is refused rather than kept.
const LIVE_STATE_MAX: usize = 512 * 1024;
/// A live game with no change for this long, in ms, is stalled: a day without a move.
const STALL_MS: i64 = 24 * 60 * 60 * 1000;
/// How many live games one user may host at once: a device may bring games it started offline,
/// and the count is only so nobody can fill the disk. The interface keeps its own ten.
const LIVE_GAMES_MAX: i64 = 50;
/// How long ago a change may be claimed, in ms: a year. A device never sends a time of its own,
/// only how long ago its last change was.
const AGE_MAX: i64 = 365 * 24 * 60 * 60 * 1000;
/// The most characters a state's writer id holds.
const WRITER_MAX: usize = 64;

/// The game state the server reads from what the device sends: the moments and turn the summary
/// shows, and each seat's who, name, life, out, deck name, commanders, colour and art. The rest of
/// the device's game is kept in the stored JSON as sent, unknown fields and all.
#[derive(Deserialize)]
struct LiveState {
    format: String,
    layout: String,
    started_at: i64,
    turn: i64,
    active: i64,
    /// The random id of the device that last changed the state, as the device keeps it. It is
    /// kept with the state as sent, like every field the server does not read, and read back to
    /// tell the devices of one game apart.
    #[serde(default)]
    writer: Option<String>,
    seats: Vec<LiveSeat>,
}

/// One seat of a live game as the server reads it. Fields the summary does not show keep their
/// defaults when the device leaves them out, so a state that is missing one is still read.
#[derive(Deserialize)]
struct LiveSeat {
    /// Who sits the seat: an account user or a guest, or nothing while the seat is
    /// unclaimed.
    who: Option<LiveWho>,
    name: String,
    life: i64,
    out: bool,
    #[serde(default)]
    colour: String,
    #[serde(default)]
    art: Option<String>,
    #[serde(default)]
    deck: Option<LiveDeck>,
    #[serde(default)]
    commanders: Vec<String>,
    /// The counters the seat carries; a state sent before they were kept has none, and reads
    /// empty.
    #[serde(default)]
    counters: Vec<SeatCounter>,
}

/// Who sits a seat: an account user, by id, or a guest. Only a user is kept among the
/// seated, to find the games they sit in.
#[derive(Deserialize)]
struct LiveWho {
    kind: String,
    /// The user's id; a guest has none.
    #[serde(default)]
    id: i64,
}

/// The deck a seat plays, as the device sends it; only its name is read for the summary.
#[derive(Deserialize)]
struct LiveDeck {
    #[serde(default)]
    name: String,
}

/// One seat of a live game as the summary answers it: the name, life and out the tile shows, the
/// deck name and commanders, the colour and art the tile is drawn in, the counters the seat
/// carries, so a Playing now card can show the ones above 0 read only, and the seat user's games
/// and wins, for the tile's record.
#[derive(Serialize, utoipa::ToSchema)]
pub struct LiveSeatSummary {
    name: String,
    life: i64,
    out: bool,
    deck_name: Option<String>,
    commanders: Vec<String>,
    colour: String,
    art: Option<String>,
    counters: Vec<SeatCounter>,
    /// The seat user's games across their accepted saved game seats, the same count the
    /// Statistics page draws from; nothing for a guest, an unclaimed seat, or a user with no
    /// saved games.
    games: Option<i64>,
    /// The games among those the seat user won; nothing wherever [games](Self::games) is.
    wins: Option<i64>,
}

/// The games and wins each of these users holds across the accepted seats they sit as a user, in
/// one query: the count the deck record answers, per user. A user with no accepted seat is left
/// out of the answer, and reads as no games and no wins.
async fn seat_records(db: &sqlx::SqlitePool, users: &[i64]) -> AppResult<HashMap<i64, (i64, i64)>> {
    if users.is_empty() {
        return Ok(HashMap::new());
    }
    let ids = serde_json::to_string(users).map_err(|e| AppError::Internal(e.to_string()))?;
    // The ids only feed the lookup in the WHERE, never a column of the answer, the way the card
    // art lookup above reads its names.
    let rows = sqlx::query!(
        r#"SELECT gs.user AS "user!", COUNT(*) AS "games!",
                  COALESCE(SUM(CASE WHEN g.winner = gs.seat THEN 1 ELSE 0 END), 0) AS "wins!"
           FROM game_seats gs JOIN games g ON g.id = gs.game
           WHERE gs.answer = 'accepted' AND gs.user IN (SELECT value FROM json_each(?))
           GROUP BY gs.user"#,
        ids
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.user, (r.games, r.wins)))
        .collect())
}

/// The live game summary's stalled, host and close answers, gathered in their own type and
/// flattened into the answer, so the answer keeps its yes-or-no flags whole and in one place.
#[derive(Serialize, utoipa::ToSchema)]
struct Standing {
    /// No change for a day.
    stalled: bool,
    /// Whether the signed-in user hosts this game.
    is_host: bool,
    /// Whether the signed-in user may end or discard this game: the host, or an admin.
    can_close: bool,
}

/// A live game as the summary answers it: enough to draw its card and watch it, and never the
/// full state. Every signed-in user is answered it, save a stalled game, which goes only to its
/// host, its seated users and an admin.
#[derive(Serialize, utoipa::ToSchema)]
pub struct LiveGameSummary {
    device_id: String,
    /// The host's name.
    host: String,
    format: String,
    started_at: i64,
    updated_at: i64,
    turn: i64,
    /// The seat whose turn it is.
    active: i64,
    seats: Vec<LiveSeatSummary>,
    /// Whether one of the game's seats is claimed by the signed-in user.
    seated: bool,
    /// The summary's stalled, host and close answers, as its own flags.
    #[serde(flatten)]
    standing: Standing,
}

/// The checks a live game's state passes before it is kept: 2 to 6 seats, a known format and
/// layout key, each name 1 to 32 characters, a writer id of at most 64 characters, and every
/// seated user that exists. A seat naming a user that is gone sits on as a guest by the same
/// name instead of refused, the way `resolve_refs` settles a finished game, so the game goes on
/// saving; the indices of those seats are answered, to clean the stored state with. An unclaimed
/// seat names nobody and passes.
async fn check_live(state: &AppState, game: &mut LiveState) -> AppResult<Vec<usize>> {
    if game.seats.len() < MIN_SEATS || game.seats.len() > MAX_SEATS {
        return Err(AppError::bad("A game holds 2 to 6 seats"));
    }
    if !FORMATS.contains(&game.format.as_str()) {
        return Err(AppError::bad("Unknown format"));
    }
    if !LAYOUT_KEYS.contains(&game.layout.as_str()) {
        return Err(AppError::bad("Unknown layout"));
    }
    if game
        .writer
        .as_ref()
        .is_some_and(|writer| writer.chars().count() > WRITER_MAX)
    {
        return Err(AppError::bad("That is not a game the server can read"));
    }
    let mut cleared: Vec<usize> = Vec::new();
    for (index, seat) in game.seats.iter_mut().enumerate() {
        checked_name(&seat.name, NAME_MAX)?;
        // A seat named as a user names a user that sits at the table; one that is gone sits on
        // as a guest by the same name, as resolve_refs settles a deleted user of a finished game.
        if let Some(who) = &seat.who
            && who.kind == "user"
        {
            let known = sqlx::query_scalar!("SELECT id FROM users WHERE id = ?", who.id)
                .fetch_optional(&state.db)
                .await?
                .is_some();
            if !known {
                seat.who = Some(LiveWho {
                    kind: "guest".to_owned(),
                    id: 0,
                });
                cleared.push(index);
            }
        }
    }
    Ok(cleared)
}

/// Builds a summary from a kept live game's row and its parsed state, with the seated users'
/// games and wins records the whole list gathered in one query; `moments` carries the game's
/// start and its last change. A stalled game is answered only to its host, its seated users and
/// an admin; to anyone else it is None, and stays out of the list.
fn live_summary(
    device_id: &str,
    host_id: i64,
    host_name: &str,
    game: LiveState,
    moments: (i64, i64),
    session: &Session,
    records: &HashMap<i64, (i64, i64)>,
) -> Option<LiveGameSummary> {
    let (started_at, updated_at) = moments;
    let LiveState {
        format,
        turn,
        active,
        seats,
        ..
    } = game;
    let is_host = host_id == session.user_id;
    // Whether one of the seats is the signed-in user's is read now, before the seats are taken.
    let seated = seats.iter().any(|s| {
        s.who
            .as_ref()
            .is_some_and(|w| w.kind == "user" && w.id == session.user_id)
    });
    let stalled = now_ms() - updated_at > STALL_MS;
    // A stalled game goes only to its host, its seated users and an admin.
    if stalled && !is_host && !seated && !session.is_admin {
        return None;
    }
    Some(LiveGameSummary {
        device_id: device_id.to_owned(),
        host: host_name.to_owned(),
        format,
        started_at,
        updated_at,
        turn,
        active,
        seats: seats
            .into_iter()
            .map(|s| {
                let record = s
                    .who
                    .as_ref()
                    .filter(|w| w.kind == "user")
                    .and_then(|w| records.get(&w.id));
                LiveSeatSummary {
                    name: s.name,
                    life: s.life,
                    out: s.out,
                    deck_name: s.deck.map(|d| d.name),
                    commanders: s.commanders,
                    colour: s.colour,
                    art: s.art,
                    counters: s.counters,
                    games: record.map(|r| r.0),
                    wins: record.map(|r| r.1),
                }
            })
            .collect(),
        seated,
        standing: Standing {
            stalled,
            is_host,
            can_close: is_host || session.is_admin,
        },
    })
}

/// The query a put of a live state carries, beside the device id: the moment of the copy this
/// device last had, and how long ago its last change was made. A device never sends a time of
/// its own, for its clock may be wrong.
#[derive(Deserialize, utoipa::IntoParams)]
pub struct LivePutQuery {
    /// The `updated_at` the server answered for the copy this device last had; absent for a game
    /// the server never answered to it.
    #[serde(default)]
    base: Option<i64>,
    /// How long ago the last change was made, in ms: 0 when negative, a year at most.
    #[serde(default)]
    age: Option<i64>,
}

/// What a taken state answers: the moment it is kept under, in ms. It only ever grows, and names
/// one state: it is what `base` is compared with, the device's next `base`.
#[derive(Serialize, utoipa::ToSchema)]
pub struct LiveMoment {
    updated_at: i64,
}

/// Keeps a game going on the server: the host sends the whole game state with every change. It
/// creates the live game the first time (the host is the session's user) and replaces its state
/// after; another user sending to a device id they do not host is answered as if it did not exist,
/// and a device id recorded closed is answered 410 Gone, so a device still showing a closed game
/// cannot bring it back. A device that is behind is told so with a 409: it sends the moment its
/// copy has as `base` and how long ago its last change was as `age`, and the state is taken when
/// that copy is the kept one, when the same device wrote both, or when its change is later than
/// the kept moment. The state is kept as sent, unknown fields and all.
#[utoipa::path(
    put,
    path = "/api/games/live/{device_id}",
    params(("device_id" = String, Path), LivePutQuery),
    responses((status = OK, body = LiveMoment))
)]
pub async fn put_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(device_id): Path<String>,
    Query(query): Query<LivePutQuery>,
    body: Body,
) -> AppResult<Json<LiveMoment>> {
    checked_id(&device_id)?;
    // A state past 512 KiB is refused rather than read; the read is capped just past it so a huge
    // body is never buffered whole.
    let bytes = axum::body::to_bytes(body, LIVE_STATE_MAX + 1)
        .await
        .map_err(|_| AppError::bad("That game is too large"))?;
    if bytes.len() > LIVE_STATE_MAX {
        return Err(AppError::bad("That game is too large"));
    }
    // A state that is not a JSON object is refused before anything reads it: serde reads a struct
    // from an array of its fields in order, and the writes by index below and by the watch answer
    // would panic on one.
    if !serde_json::from_slice::<Value>(&bytes).is_ok_and(|value| value.is_object()) {
        return Err(AppError::bad("That is not a game the server can read"));
    }
    let mut game = serde_json::from_slice::<LiveState>(&bytes)
        .map_err(|_| AppError::bad("That is not a game the server can read"))?;
    let mut stored = String::from_utf8_lossy(&bytes).into_owned();
    let cleared = check_live(&state, &mut game).await?;
    if !cleared.is_empty() {
        // The stored state is the cleaned one: a seat whose user is gone sits on as a guest by
        // its name, and the extra fields the state was sent with stay as they are.
        let mut value: Value =
            serde_json::from_slice(&bytes).map_err(|e| AppError::Internal(e.to_string()))?;
        for index in cleared {
            value["seats"][index]["who"] = json!({ "kind": "guest" });
        }
        stored = serde_json::to_string(&value).map_err(|e| AppError::Internal(e.to_string()))?;
    }
    let mut tx = crate::db::begin(&state.db).await?;
    // Only the host may send to a device id that is already kept; anyone else is told it does not
    // exist, as a game that is not theirs.
    let kept = sqlx::query!(
        "SELECT host, state, updated_at FROM live_games WHERE device_id = ?",
        device_id
    )
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(kept) = &kept
        && kept.host != session.user_id
    {
        return Err(AppError::NotFound);
    }
    // A closed game stays closed: a device still showing it cannot bring it back.
    let closed = sqlx::query_scalar!(
        "SELECT closed_at FROM closed_live_games WHERE device_id = ?",
        device_id
    )
    .fetch_optional(&mut *tx)
    .await?;
    if closed.is_some() {
        return Err(AppError::Gone);
    }
    // How long ago the change was made, clamped: 0 when negative, a year at most. The server's
    // now stands in for the device's clock, which may be wrong.
    let now = now_ms();
    let changed = match query.age {
        Some(age) => now - age.clamp(0, AGE_MAX),
        None => now,
    };
    let updated_at = if let Some(kept) = kept {
        // The state is taken when the device's copy is the kept one, when the same device wrote
        // both, or when its change is later than the kept moment; an interface from before the
        // moment and the age, with neither, is always taken.
        let kept_writer = serde_json::from_str::<LiveState>(&kept.state)
            .ok()
            .and_then(|s| s.writer);
        let taken = (query.base.is_none() && query.age.is_none())
            || query.base == Some(kept.updated_at)
            || (game.writer.is_some() && game.writer == kept_writer)
            || changed > kept.updated_at;
        if !taken {
            return Err(AppError::Conflict);
        }
        // The moment only ever grows, and names one state.
        changed.max(kept.updated_at + 1)
    } else {
        // Counted under the same write lock as the insert, so two sends at once cannot pass the
        // limit.
        let hosted = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM live_games WHERE host = ?",
            session.user_id
        )
        .fetch_one(&mut *tx)
        .await?;
        if hosted >= LIVE_GAMES_MAX {
            return Err(AppError::bad(format!(
                "You have {LIVE_GAMES_MAX} games in progress. End or discard one to start another."
            )));
        }
        changed
    };
    sqlx::query!(
        r#"INSERT INTO live_games (device_id, host, state, started_at, updated_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE
           SET state = excluded.state, updated_at = excluded.updated_at,
               started_at = excluded.started_at"#,
        device_id,
        session.user_id,
        stored,
        game.started_at,
        updated_at,
        now_ms()
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(LiveMoment { updated_at }))
}

/// Every live game on the instance, newest change first, each as a summary only: never the full
/// state. A stalled game is answered only to its host, its seated users and an admin; every other
/// game is answered to every signed-in user, so any game can be watched, and the host or an admin
/// can close any game.
#[utoipa::path(
    get,
    path = "/api/games/live",
    responses((status = OK, body = [LiveGameSummary]))
)]
pub async fn list_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<LiveGameSummary>>> {
    let rows = sqlx::query!(
        r#"SELECT lg.device_id AS device_id, lg.host AS "host!", u.username AS "host_name!",
                  lg.state AS state, lg.started_at AS "started_at!", lg.updated_at AS "updated_at!"
           FROM live_games lg JOIN users u ON u.id = lg.host
           ORDER BY lg.updated_at DESC"#
    )
    .fetch_all(&state.db)
    .await?;
    // Each game's state is read once; a game whose state cannot be read is left out of the list
    // rather than taking the list away from everybody, and is logged by its device id alone.
    let mut read = Vec::with_capacity(rows.len());
    let mut users: HashSet<i64> = HashSet::new();
    for r in rows {
        let Ok(game) = serde_json::from_str::<LiveState>(&r.state) else {
            tracing::warn!(
                device_id = %r.device_id,
                "a live game's state could not be read; it is left out of the list"
            );
            continue;
        };
        for seat in &game.seats {
            if let Some(who) = &seat.who
                && who.kind == "user"
            {
                users.insert(who.id);
            }
        }
        read.push((r, game));
    }
    // The seated users' records for the whole list, in one query over every game.
    let users: Vec<i64> = users.into_iter().collect();
    let records = seat_records(&state.db, &users).await?;
    let mut games = Vec::with_capacity(read.len());
    for (r, game) in read {
        if let Some(summary) = live_summary(
            &r.device_id,
            r.host,
            &r.host_name,
            game,
            (r.started_at, r.updated_at),
            &session,
            &records,
        ) {
            games.push(summary);
        }
    }
    Ok(Json(games))
}

/// One live game's full state, for the host to resume on another device; anyone else is answered
/// as if the game did not exist. The row's `updated_at` comes with the answer as the state's own
/// `updated_at` field, written over what the device stored, so the device knows its `base` for its
/// next put; the Android app drops answer headers, so a header would never reach it. The rest of
/// the body stays the state as stored.
#[utoipa::path(
    get,
    path = "/api/games/live/{device_id}",
    params(("device_id" = String, Path)),
    responses((status = OK, body = Value))
)]
pub async fn get_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(device_id): Path<String>,
) -> AppResult<Json<Value>> {
    let row = sqlx::query!(
        "SELECT host, state, updated_at FROM live_games WHERE device_id = ?",
        device_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if row.host != session.user_id {
        return Err(AppError::NotFound);
    }
    let mut value =
        serde_json::from_str::<Value>(&row.state).map_err(|e| AppError::Internal(e.to_string()))?;
    // The row's moment rides in the answer as the state's own `updated_at`, written over what the
    // device stored: the Android app drops answer headers, so a header would never reach it. A
    // state stored before the object check is left as it is, rather than written into.
    if value.is_object() {
        value["updated_at"] = json!(row.updated_at);
    }
    Ok(Json(value))
}

/// One live game's stored state for watching: any signed-in user is answered it, the same JSON
/// the host's read answers, with the history left out and an empty list in its place. A game that
/// does not exist, or is closed, answers 404; a stalled game answers 404 to anyone who is not its
/// host, seated in it, or an admin, as in the list. Who sits the game is read from its state, as
/// the summary does.
#[utoipa::path(
    get,
    path = "/api/games/live/{device_id}/watch",
    params(("device_id" = String, Path)),
    responses((status = OK, body = Value))
)]
pub async fn watch_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(device_id): Path<String>,
) -> AppResult<Json<Value>> {
    let row = sqlx::query!(
        r#"SELECT lg.host AS "host!", lg.state AS state, lg.updated_at AS "updated_at!"
           FROM live_games lg WHERE lg.device_id = ?"#,
        device_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let mut value =
        serde_json::from_str::<Value>(&row.state).map_err(|e| AppError::Internal(e.to_string()))?;
    let seated = serde_json::from_str::<LiveState>(&row.state).is_ok_and(|game| {
        game.seats.iter().any(|s| {
            s.who
                .as_ref()
                .is_some_and(|w| w.kind == "user" && w.id == session.user_id)
        })
    });
    // A stalled game answers only to its host, its seated users and an admin; anyone else is
    // told it does not exist, as in the list.
    let stalled = now_ms() - row.updated_at > STALL_MS;
    if stalled && row.host != session.user_id && !seated && !session.is_admin {
        return Err(AppError::NotFound);
    }
    // The history is left out of what watching answers: an empty list goes in its place.
    value["history"] = json!([]);
    // The row's moment rides in the answer as the state's own `updated_at`, as the host's read
    // answers it, so watching answers the same JSON the host's read does.
    value["updated_at"] = json!(row.updated_at);
    Ok(Json(value))
}

/// Drops a live game and records its device id closed, so a device still showing it cannot put
/// it back; the host or an admin may, and anyone else is answered as if the game did not exist.
/// Its seated users go with it.
#[utoipa::path(
    delete,
    path = "/api/games/live/{device_id}",
    params(("device_id" = String, Path)),
    responses((status = NO_CONTENT))
)]
pub async fn remove_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(device_id): Path<String>,
) -> AppResult<StatusCode> {
    let host = sqlx::query_scalar!("SELECT host FROM live_games WHERE device_id = ?", device_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    if host != session.user_id && !session.is_admin {
        return Err(AppError::NotFound);
    }
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query!(
        "INSERT OR IGNORE INTO closed_live_games (device_id, closed_at) VALUES (?, ?)",
        device_id,
        now_ms()
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM live_games WHERE device_id = ?", device_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The winner an end is asked for: a seat's number, or nothing for a draw.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EndBody {
    winner: Option<i64>,
}

/// A live game's full state as the device sent it, read back to build the finished game when the
/// game is ended from the server. Fields a state may not carry start at their defaults, as the
/// summaries read them.
#[derive(Deserialize)]
struct FullState {
    format: String,
    starting_life: i64,
    layout: String,
    /// When the game started, in ms, as the device keeps it.
    started_at: i64,
    turn: i64,
    active: i64,
    /// The seat the game started from; a state sent before it was kept has none, and reads the
    /// active seat.
    #[serde(default)]
    first: Option<i64>,
    seats: Vec<FullSeat>,
}

/// One seat of a live game's full state, read back for the finished game: everything the finished
/// game's seat carries.
#[derive(Deserialize)]
struct FullSeat {
    who: Option<LiveWho>,
    name: String,
    life: i64,
    #[serde(default)]
    poison: i64,
    out: bool,
    #[serde(default)]
    out_by: Option<String>,
    #[serde(default)]
    deck: Option<FullDeck>,
    #[serde(default)]
    commanders: Vec<String>,
    #[serde(default)]
    counters: Vec<SeatCounter>,
    #[serde(default)]
    time_ms: i64,
}

/// The deck a seat plays, read back for the finished game: its id and its name.
#[derive(Deserialize)]
struct FullDeck {
    id: i64,
    name: String,
}

/// Ends a live game from any device that may close it: the host, or an admin. The finished game is
/// built from the state the server keeps, exactly as the device's own end builds it, kept under
/// the live game's host and not under the one ending it, and the live game goes with its device id
/// recorded closed. Its end is the moment of the last change at the table, never before the start.
/// Anyone else is answered as if the game did not exist.
#[utoipa::path(
    post,
    path = "/api/games/live/{device_id}/end",
    params(("device_id" = String, Path)),
    request_body = EndBody,
    responses((status = OK, body = SavedGame))
)]
pub async fn end_live(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(device_id): Path<String>,
    Json(body): Json<EndBody>,
) -> AppResult<Json<SavedGame>> {
    let row = sqlx::query!(
        "SELECT host, state, updated_at FROM live_games WHERE device_id = ?",
        device_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if row.host != session.user_id && !session.is_admin {
        return Err(AppError::NotFound);
    }
    let st = serde_json::from_str::<FullState>(&row.state)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // The finished game the device's own end would have built from this state: its times go from
    // ms to the Unix seconds the server keeps, and the seats carry who sat them as they sat.
    let mut finished = NewGame {
        device_id,
        format: st.format,
        starting_life: st.starting_life,
        layout: st.layout,
        started_at: st.started_at / 1000,
        // The last change at the table, in the seconds the server keeps, never before the start.
        ended_at: (row.updated_at / 1000).max(st.started_at / 1000),
        turns: st.turn,
        winner: body.winner,
        first_seat: Some(st.first.unwrap_or(st.active)),
        seats: st
            .seats
            .into_iter()
            .map(|s| NewGameSeat {
                user: s.who.as_ref().filter(|w| w.kind == "user").map(|w| w.id),
                guest: s.who.as_ref().is_some_and(|w| w.kind != "user"),
                player: None,
                name: s.name,
                deck: s.deck.as_ref().map(|d| d.id),
                deck_name: s.deck.as_ref().map(|d| d.name.clone()),
                commanders: s.commanders,
                life: s.life,
                poison: s.poison,
                out: s.out,
                out_by: if s.out { s.out_by } else { None },
                counters: s.counters,
                time_ms: s.time_ms,
            })
            .collect(),
    };
    checked(&finished)?;
    store_finished(&state, &mut finished, row.host, &session)
        .await
        .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A moment in UTC seconds; the zones are handed in, never set in the environment.
    fn moment_utc(year: i16, month: i8, day: i8, hour: i8, minute: i8) -> i64 {
        jiff::civil::datetime(year, month, day, hour, minute, 0, 0)
            .to_zoned_datetime(TimeZone::UTC)
            .unwrap()
            .timestamp()
            .as_second()
    }

    #[test]
    fn a_game_counts_in_the_month_of_the_zone_it_ends_in() {
        // 23:30 UTC on 31 December: still December in UTC, already January in Rome.
        let end = moment_utc(2025, 12, 31, 23, 30);
        assert_eq!(month_key(end, &TimeZone::UTC), "2025-12");
        let rome = TimeZone::get("Europe/Rome").unwrap();
        assert_eq!(month_key(end, &rome), "2026-01");
    }
}
