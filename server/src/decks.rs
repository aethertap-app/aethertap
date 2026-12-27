//! Decks: their cards on boards, and the lines an import could not match.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::decklist::{self, Board, Line};
use crate::error::{AppError, AppResult, checked_name};
use crate::scryfall::{self, CardView};
use crate::settings::{self, Setting};
use crate::time::{DAY, now};

pub(crate) const NAME_MAX: usize = 120;
/// Lines one import may hold; a Commander deck with its maybeboard and tokens is far below it.
pub(crate) const IMPORT_MAX_LINES: usize = 1000;
/// The most different cards a deck holds, counted over all boards with the same card on two
/// boards once. A deck past it stays and may gain copies of cards it has, but no other card.
pub(crate) const CARDS_MAX: usize = 1000;

/// A number as the refusals write it: 1,050.
fn with_commas(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// The refusal when a deck would hold past the limit of different cards, with the real numbers.
fn over_limit(total: usize) -> AppError {
    AppError::bad(format!(
        "This deck would hold {} different cards, {} too many",
        with_commas(total),
        with_commas(total.saturating_sub(CARDS_MAX))
    ))
}

/// The card's identity in a deck: for a token its Scryfall id, for any other card its oracle id,
/// or its Scryfall id when it has none. The same card is the same identity however it is printed,
/// so the copies of one card on one board join. For cards not kept yet; a kept card's is the column
/// `cards.ident`, by the same rule.
fn card_identity(card: &Value) -> String {
    if scryfall::is_token(card) {
        scryfall::id_of(card).unwrap_or_default().to_owned()
    } else {
        scryfall::oracle_id(card)
            .unwrap_or_else(|| scryfall::id_of(card).unwrap_or_default())
            .to_owned()
    }
}

/// Whether tokens are added by themselves after an import, from the owner's setting.
pub(crate) async fn auto_tokens(state: &AppState) -> AppResult<bool> {
    Ok(settings::load(&state.db)
        .await?
        .get(Setting::AutoTokens.key())
        .and_then(Value::as_bool)
        .unwrap_or(true))
}

/// The identities of the cards the deck already holds, one per different card.
async fn deck_identities(state: &AppState, id: i64) -> AppResult<HashSet<String>> {
    let rows = sqlx::query!(
        r#"SELECT c.ident AS "identity!: String"
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ?"#,
        id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().map(|r| r.identity).collect())
}

/// The refusal when adding cards of these identities to a deck holding `existing` would take it
/// past the limit. A deck already past the limit may still gain copies of cards it has, so only an
/// identity it does not have yet counts against it.
fn check_card_limit(
    existing: &HashSet<String>,
    identities: impl Iterator<Item = String>,
) -> AppResult<()> {
    let mut total = existing.clone();
    let mut gained = 0;
    for ident in identities {
        if total.insert(ident) {
            gained += 1;
        }
    }
    if gained > 0 && total.len() > CARDS_MAX {
        return Err(over_limit(total.len()));
    }
    Ok(())
}

/// The decks a refresh is running for, kept with the app state so a second request for a deck
/// being refreshed answers at once. In memory only, and lost on restart; a refresh runs once per
/// deck, so a restart mid refresh loses nothing that is not asked for again.
#[derive(Clone, Default)]
pub struct Refreshing {
    decks: Arc<Mutex<HashSet<i64>>>,
}

/// Holds a deck claimed for a refresh; the deck is given back when the guard is dropped, even if
/// the work panics, so a deck is never left claimed until the server restarts.
pub struct RefreshGuard {
    decks: Arc<Mutex<HashSet<i64>>>,
    id: i64,
}

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        self.decks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.id);
    }
}

impl Refreshing {
    /// Claims the deck for a refresh and answers the guard that gives it back; none when a refresh
    /// already runs for it.
    pub fn claim(&self, id: i64) -> Option<RefreshGuard> {
        let mut decks = self.decks.lock().unwrap_or_else(PoisonError::into_inner);
        if decks.insert(id) {
            Some(RefreshGuard {
                decks: self.decks.clone(),
                id,
            })
        } else {
            None
        }
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct DeckSummary {
    id: i64,
    name: String,
    /// The deck's author: the name held with it, or its owner's username.
    author: String,
    format: Option<String>,
    updated_at: i64,
    /// Cards counted with their copies, all boards but the maybeboard and tokens.
    cards: i64,
    /// The art of the deck: the one its owner chose, else the first card's as ever.
    cover: Option<String>,
    /// The owner's labels, sorted ignoring case; empty for a deck the reader does not own.
    tags: Vec<String>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct DeckCard {
    id: i64,
    pub board: Board,
    pub quantity: i64,
    category: Option<String>,
    position: i64,
    pub card: CardView,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Miss {
    id: i64,
    line: String,
    reason: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Deck {
    id: i64,
    pub(crate) name: String,
    /// The deck's author: the name held with it, or its owner's username.
    pub(crate) author: String,
    pub(crate) format: Option<String>,
    updated_at: i64,
    /// The one art the owner chose for the deck, and nothing else: null until they choose one.
    cover: Option<String>,
    pub cards: Vec<DeckCard>,
    /// The owner's labels, sorted ignoring case; empty when the reader does not own the deck.
    tags: Vec<String>,
    misses: Vec<Miss>,
    /// Whether the signed-in user owns this deck; false when it is another user's.
    mine: bool,
}

/// A deck of another user, as any signed-in user reads it: who owns it, and the deck's own
/// fields as the owner's list holds them, with the tags always empty.
#[derive(Serialize, utoipa::ToSchema)]
pub struct OtherDeck {
    user_id: i64,
    username: String,
    #[serde(flatten)]
    summary: DeckSummary,
}

pub(crate) fn check_name(name: &str) -> AppResult<String> {
    checked_name(name, NAME_MAX)
}

/// The formats a deck may hold; create and update take nothing else.
const FORMATS: [&str; 2] = ["commander", "standard"];

/// The most tags a deck holds, and the most characters each tag may run to.
const TAGS_MAX: usize = 10;
const TAG_MAX: usize = 24;

/// The deck's tags as held: each trimmed, doubles ignoring case dropped keeping the first, and
/// at most `TAGS_MAX` of them. Anything else is a refusal, before any write, like name and format.
fn check_tags(tags: &[String]) -> AppResult<Vec<String>> {
    let mut kept: Vec<String> = Vec::with_capacity(tags.len());
    for tag in tags {
        let tag = tag.trim();
        if tag.is_empty() || tag.chars().count() > TAG_MAX {
            return Err(AppError::bad(format!(
                "Each tag must be 1 to {TAG_MAX} characters"
            )));
        }
        if !kept.iter().any(|k| k.eq_ignore_ascii_case(tag)) {
            kept.push(tag.to_owned());
        }
    }
    if kept.len() > TAGS_MAX {
        return Err(AppError::bad(format!(
            "A deck holds at most {TAGS_MAX} tags"
        )));
    }
    Ok(kept)
}

/// The deck's format as held: none for an absent or empty name, the name itself when it is one
/// the app knows, and a refusal for anything else.
fn check_format(format: Option<&str>) -> AppResult<Option<String>> {
    match format.map(str::trim).filter(|f| !f.is_empty()) {
        None => Ok(None),
        Some(f) if FORMATS.contains(&f) => Ok(Some(f.to_owned())),
        Some(_) => Err(AppError::bad("Unknown format")),
    }
}

/// The most characters a deck's chosen art address may run to.
const COVER_MAX: usize = 400;

/// The parts an art address' placement may hold, each at most once, in this order.
const COVER_PARTS: [&str; 6] = ["crop", "list", "page", "home", "seat", "card"];

/// The one refusal every wrong art address gets.
fn cover_refused() -> AppError {
    AppError::bad("Invalid deck art")
}

/// One number of an art address: decimal digits and at most one dot, at most eight characters,
/// and a value from 0 to 1.
fn check_cover_number(n: &str) -> Option<f64> {
    if n.is_empty() || n.len() > 8 || n.chars().filter(|&c| c == '.').count() > 1 {
        return None;
    }
    if !n.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return None;
    }
    n.parse::<f64>().ok().filter(|v| (0.0..=1.0).contains(v))
}

/// A UUID as a card id: eight, four, four, four and twelve hex digits in dashes.
fn check_cover_uuid(id: &str) -> AppResult<()> {
    let parts: Vec<&str> = id.split('-').collect();
    let ok = parts.len() == 5
        && parts
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(p, len)| p.len() == len && p.bytes().all(|c| c.is_ascii_hexdigit()));
    if ok { Ok(()) } else { Err(cover_refused()) }
}

/// The picture of an art address: exactly one of a Scryfall card picture at its large size,
/// front or back, optionally with its version, or an MPC Autofill scan at its one width.
fn check_cover_picture(picture: &str) -> AppResult<()> {
    if let Some(rest) = picture.strip_prefix("/img/scryfall/large/") {
        let mut parts = rest.split('/');
        let hex_ok = |s: Option<&str>| {
            s.is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_hexdigit()))
        };
        if !matches!(parts.next(), Some("front" | "back"))
            || !hex_ok(parts.next())
            || !hex_ok(parts.next())
        {
            return Err(cover_refused());
        }
        // The file, with its optional ?v=<digits>, and nothing after.
        let (Some(last), None) = (parts.next(), parts.next()) else {
            return Err(cover_refused());
        };
        let (file, query) = match last.split_once('?') {
            Some((f, q)) if !q.contains('?') => (f, Some(q)),
            Some(_) => return Err(cover_refused()),
            None => (last, None),
        };
        check_cover_uuid(file.strip_suffix(".jpg").ok_or_else(cover_refused)?)?;
        if let Some(query) = query {
            let digits = query.strip_prefix("v=").ok_or_else(cover_refused)?;
            if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) {
                return Err(cover_refused());
            }
        }
        return Ok(());
    }
    if let Some(rest) = picture.strip_prefix("/img/mpc/") {
        let (id, query) = match rest.split_once('?') {
            Some((i, q)) if !q.contains('?') => (i, q),
            _ => return Err(cover_refused()),
        };
        // The picture's ending `.jpg` may be on the address or off; both are the same picture,
        // and the decks and phones hold the one without it.
        let id = id.strip_suffix(".jpg").unwrap_or(id);
        if id.is_empty()
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            || query != "w=1200"
        {
            return Err(cover_refused());
        }
        return Ok(());
    }
    Err(cover_refused())
}

/// The deck's chosen art as held: the address of a whole card picture with its placement after
/// the #, checked strictly so no browser loads anything else from it. Anything else is a refusal,
/// before any write, like name and format.
fn check_cover(cover: &str) -> AppResult<()> {
    if cover.chars().count() > COVER_MAX {
        return Err(cover_refused());
    }
    let (picture, placement) = cover.split_once('#').ok_or_else(cover_refused)?;
    check_cover_picture(picture)?;
    // The parts come in the order of COVER_PARTS, each at most once; the ones between may sit
    // apart, and only crop, the first of them, must be there.
    let mut last: Option<usize> = None;
    let mut saw_crop = false;
    for part in placement.split(';') {
        let (name, value) = part.split_once('=').ok_or_else(cover_refused)?;
        let at = COVER_PARTS
            .iter()
            .position(|p| *p == name)
            .ok_or_else(cover_refused)?;
        if last.is_some_and(|l| at <= l) {
            return Err(cover_refused());
        }
        last = Some(at);
        saw_crop |= at == 0;
        let numbers: Vec<&str> = value.split(',').collect();
        match name {
            "crop" => {
                if numbers.len() != 4 {
                    return Err(cover_refused());
                }
                for (i, n) in numbers.iter().enumerate() {
                    let v = check_cover_number(n).ok_or_else(cover_refused)?;
                    // The box's own size has to hold a picture, so its last two numbers are
                    // above 0.
                    if i >= 2 && v <= 0.0 {
                        return Err(cover_refused());
                    }
                }
            }
            "list" | "page" | "home" | "seat" => {
                if numbers.len() != 2 || numbers.iter().any(|n| check_cover_number(n).is_none()) {
                    return Err(cover_refused());
                }
            }
            "card" => check_cover_uuid(value)?,
            _ => return Err(cover_refused()),
        }
    }
    if !saw_crop {
        return Err(cover_refused());
    }
    Ok(())
}

/// Whether a board is the commander or the main board: a change that lands on either of these
/// two boards makes the owner the deck's author.
fn commander_or_main(board: &str) -> bool {
    matches!(board, "commander" | "main")
}

/// The board and quantity a deck card holds today, before any change lands on it.
async fn card_state(state: &AppState, card_id: i64, id: i64) -> AppResult<Option<(String, i64)>> {
    Ok(sqlx::query!(
        "SELECT board, quantity FROM deck_cards WHERE id = ? AND deck_id = ?",
        card_id,
        id
    )
    .fetch_optional(&state.db)
    .await?
    .map(|c| (c.board, c.quantity)))
}

/// Whether a card change makes the owner the deck's author: a count or board change that lands
/// on the commander or main board, on the way in or on the way out. One that leaves the two
/// boards alone or changes nothing there changes the author not.
fn author_moves_to_owner(current: Option<&(String, i64)>, change: &CardChange) -> bool {
    let Some((board, quantity)) = current else {
        return false;
    };
    change
        .quantity
        .is_some_and(|q| q != *quantity && commander_or_main(board))
        || change.board.is_some_and(|b| {
            let key = b.key();
            board != key && (commander_or_main(board) || commander_or_main(key))
        })
}

/// The deck changed now, which moves it to the top of its owner's list. A deck deleted meanwhile
/// answers not found.
async fn moved(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, id: i64) -> AppResult<()> {
    let at = now();
    let done = sqlx::query!("UPDATE decks SET updated_at = ? WHERE id = ?", at, id)
        .execute(&mut **tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// The owner is the deck's author from here on, whatever it was imported from.
async fn author_is_owner(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, id: i64) -> AppResult<()> {
    sqlx::query!("UPDATE decks SET author = NULL WHERE id = ?", id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Moves a deck card onto a board: onto a board that already holds the same card the two merge,
/// the way a copy does. The same card is the same `scryfall_id`, or the same `oracle_id` when
/// neither card is a token, so two printings of one card on the board are one card.
async fn move_to_board(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    row: i64,
    id: i64,
    key: &str,
) -> AppResult<()> {
    let existing = sqlx::query!(
        r#"SELECT other.id AS "id!"
           FROM deck_cards me JOIN cards cm ON cm.scryfall_id = me.scryfall_id
           JOIN deck_cards other ON other.deck_id = me.deck_id AND other.board = ? AND other.id <> me.id
           JOIN cards co ON co.scryfall_id = other.scryfall_id
           WHERE me.id = ? AND me.deck_id = ?
             AND cm.ident = co.ident"#,
        key,
        row,
        id
    )
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(other) = existing {
        merge_rows(tx, row, other.id).await?;
    } else {
        let done = sqlx::query!(
            "UPDATE deck_cards SET board = ?,
                 position = (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards WHERE deck_id = ? AND board = ?)
             WHERE id = ? AND deck_id = ?",
            key,
            id,
            key,
            row,
            id
        )
        .execute(&mut **tx)
        .await?;
        if done.rows_affected() == 0 {
            return Err(AppError::NotFound);
        }
    }
    Ok(())
}

/// Whether the deck belongs to `user_id`, checked in SQL; someone else's id answers exactly like
/// an id that does not exist.
pub(crate) async fn owned(state: &AppState, user_id: i64, id: i64) -> AppResult<()> {
    let found = sqlx::query_scalar!(
        "SELECT 1 AS one FROM decks WHERE id = ? AND user_id = ?",
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?;
    if found.is_none() {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// The cards on a deck's boards, in board then position order, for both the owner and the
/// readers of another user's deck.
async fn deck_cards(state: &AppState, id: i64) -> AppResult<Vec<DeckCard>> {
    let rows = sqlx::query!(
        r#"SELECT dc.id AS "id!", dc.board, dc.quantity, dc.category, dc.position, c.data
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? ORDER BY dc.board, dc.position"#,
        id
    )
    .fetch_all(&state.db)
    .await?;
    let mut cards = Vec::with_capacity(rows.len());
    for r in rows {
        let data: Value =
            serde_json::from_str(&r.data).map_err(|e| AppError::Internal(e.to_string()))?;
        let board = Board::from_key(&r.board)
            .ok_or_else(|| AppError::Internal(format!("board {}", r.board)))?;
        cards.push(DeckCard {
            id: r.id,
            board,
            quantity: r.quantity,
            category: r.category,
            position: r.position,
            card: scryfall::view(&data),
        });
    }
    Ok(cards)
}

/// The owner's tags of one deck, sorted ignoring case.
async fn tags_of_one(state: &AppState, id: i64) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar!(
        "SELECT tag AS \"tag!\" FROM deck_tags WHERE deck_id = ? ORDER BY tag COLLATE NOCASE",
        id
    )
    .fetch_all(&state.db)
    .await?)
}

pub async fn load(state: &AppState, user_id: i64, id: i64) -> AppResult<Deck> {
    let deck = sqlx::query!(
        r#"SELECT d.id, d.name, d.format, d.updated_at, d.cover,
                  COALESCE(d.author, u.username) AS author
           FROM decks d JOIN users u ON u.id = d.user_id
           WHERE d.id = ? AND d.user_id = ?"#,
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let cards = deck_cards(state, id).await?;
    let tags = tags_of_one(state, id).await?;
    let misses = sqlx::query_as!(
        Miss,
        r#"SELECT id AS "id!", line, reason FROM deck_misses WHERE deck_id = ? ORDER BY id"#,
        id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Deck {
        id: deck.id,
        name: deck.name,
        author: deck.author,
        format: deck.format,
        updated_at: deck.updated_at,
        cover: deck.cover,
        cards,
        tags,
        misses,
        mine: true,
    })
}

/// A deck of anyone as a reader who does not own it sees it: the body with the tags and
/// the misses held back, both the owner's alone.
async fn load_other(state: &AppState, id: i64) -> AppResult<Deck> {
    let deck = sqlx::query!(
        r#"SELECT d.id, d.name, d.format, d.updated_at, d.cover,
                  COALESCE(d.author, u.username) AS author
           FROM decks d JOIN users u ON u.id = d.user_id
           WHERE d.id = ?"#,
        id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(Deck {
        id: deck.id,
        name: deck.name,
        author: deck.author,
        format: deck.format,
        updated_at: deck.updated_at,
        cover: deck.cover,
        cards: deck_cards(state, id).await?,
        tags: Vec::new(),
        misses: Vec::new(),
        mine: false,
    })
}

/// One deck row as both lists hold it: the owner reads their own decks, and anyone reads the
/// others, each with the owner's username beside it.
#[derive(sqlx::FromRow)]
struct ListRow {
    id: i64,
    user_id: i64,
    username: String,
    name: String,
    author: String,
    format: Option<String>,
    updated_at: i64,
    cards: i64,
    cover: Option<String>,
    /// The deck's own chosen art, which wins over the lead card's.
    deck_cover: Option<String>,
}

impl DeckSummary {
    /// One deck row as a summary, the way both the owner's list and the other players' one hold it.
    fn from_row(row: &ListRow, tags: Vec<String>) -> Self {
        DeckSummary {
            id: row.id,
            name: row.name.clone(),
            author: row.author.clone(),
            format: row.format.clone(),
            updated_at: row.updated_at,
            cards: row.cards,
            // The deck's own chosen art wins; else the lead card's Scryfall art, and the page
            // cuts its art out of it.
            cover: row.deck_cover.clone().or_else(|| {
                row.cover
                    .as_deref()
                    .and_then(|d| serde_json::from_str::<Value>(d).ok())
                    .and_then(|v| scryfall::art(&v))
            }),
            tags,
        }
    }
}

impl OtherDeck {
    fn from_row(row: &ListRow) -> Self {
        OtherDeck {
            user_id: row.user_id,
            username: row.username.clone(),
            // The tags are the owner's alone, so they are always empty here.
            summary: DeckSummary::from_row(row, Vec::new()),
        }
    }
}

/// The decks of one user, or of everyone else: by username ignoring case, the newest change first.
async fn list_rows(db: &sqlx::SqlitePool, user_id: i64, mine: bool) -> AppResult<Vec<ListRow>> {
    Ok(sqlx::query_as!(
        ListRow,
        r#"SELECT d.id AS "id!", d.user_id AS "user_id!", u.username AS username,
                  d.name, COALESCE(d.author, u.username) AS author, d.format, d.updated_at,
                  COALESCE((SELECT SUM(quantity) FROM deck_cards WHERE deck_id = d.id AND board IN ('commander', 'main', 'side')), 0) AS "cards!",
                  (SELECT c.data FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
                   WHERE dc.deck_id = d.id AND dc.board IN ('commander', 'main')
                   ORDER BY dc.board = 'main', dc.position LIMIT 1) AS cover,
                   d.cover AS deck_cover
           FROM decks d JOIN users u ON u.id = d.user_id
           WHERE (d.user_id = ?) = ?
           ORDER BY u.username COLLATE NOCASE, d.updated_at DESC"#,
        user_id,
        mine
    )
    .fetch_all(db)
    .await?)
}

#[utoipa::path(get, path = "/api/decks", responses((status = OK, body = [DeckSummary])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<DeckSummary>>> {
    let rows = list_rows(&state.db, session.user_id, true).await?;
    // One query holds the tags of every deck of this user, each one's sorted ignoring case.
    let tags = sqlx::query!(
        r#"SELECT dt.deck_id AS "deck_id!", dt.tag AS "tag!"
           FROM deck_tags dt JOIN decks d ON d.id = dt.deck_id
           WHERE d.user_id = ?
           ORDER BY dt.tag COLLATE NOCASE"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    let mut by_deck: HashMap<i64, Vec<String>> = HashMap::new();
    for r in tags {
        by_deck.entry(r.deck_id).or_default().push(r.tag);
    }
    let decks = rows
        .iter()
        .map(|r| DeckSummary::from_row(r, by_deck.remove(&r.id).unwrap_or_default()))
        .collect();
    Ok(Json(decks))
}

/// Every deck of every other user, by username ignoring case and then the newest change
/// first. Anyone signed in reads it; the tags never leave with it.
#[utoipa::path(
    get,
    path = "/api/decks/others",
    responses((status = OK, body = [OtherDeck]))
)]
pub async fn others_list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<OtherDeck>>> {
    let rows = list_rows(&state.db, session.user_id, false).await?;
    Ok(Json(rows.iter().map(OtherDeck::from_row).collect()))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewDeck {
    name: String,
    /// A format name, or nothing for none.
    format: Option<String>,
    /// The key a deck made offline is sent under. Sending the same key again answers the deck
    /// already made under it, so a lost answer cannot make a second deck.
    #[serde(default)]
    made_key: Option<i64>,
}

#[utoipa::path(post, path = "/api/decks", request_body = NewDeck, responses((status = OK, body = Deck)))]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NewDeck>,
) -> AppResult<Json<Deck>> {
    let name = check_name(&body.name)?;
    let format = check_format(body.format.as_deref())?;
    let at = now();
    // A deck sent under a key this user already has is answered as it is; the insert saves
    // nothing new. A deck made online has no key, and no key ever clashes with another.
    let fresh = sqlx::query_scalar!(
        r#"INSERT INTO decks (name, format, user_id, created_at, updated_at, made_key)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, made_key) DO NOTHING
           RETURNING id AS "id!""#,
        name,
        format,
        session.user_id,
        at,
        at,
        body.made_key
    )
    .fetch_optional(&state.db)
    .await?;
    let id = match fresh {
        Some(id) => id,
        // The deck already waits under this key; this send answers it as it is.
        None => {
            sqlx::query_scalar!(
                r#"SELECT id AS "id!" FROM decks WHERE user_id = ? AND made_key IS ?"#,
                session.user_id,
                body.made_key
            )
            .fetch_one(&state.db)
            .await?
        }
    };
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[utoipa::path(get, path = "/api/decks/{id}", params(("id" = i64, Path)), responses((status = OK, body = Deck)))]
pub async fn get(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Deck>> {
    match load(&state, session.user_id, id).await {
        Ok(deck) => Ok(Json(deck)),
        // Not the reader's own deck: another user's deck reads the same, with the tags
        // and the misses held back.
        Err(AppError::NotFound) => Ok(Json(load_other(&state, id).await?)),
        Err(e) => Err(e),
    }
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DeckChange {
    name: Option<String>,
    /// A format name, or an empty string for none.
    format: Option<String>,
    /// The whole new list of tags, replacing the old one; the tags are the owner's alone.
    tags: Option<Vec<String>>,
    /// The deck's chosen art: an address for it, an empty string to clear it, or nothing to
    /// leave it be.
    cover: Option<String>,
}

#[utoipa::path(patch, path = "/api/decks/{id}", params(("id" = i64, Path)), request_body = DeckChange, responses((status = OK, body = Deck)))]
pub async fn update(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(change): Json<DeckChange>,
) -> AppResult<Json<Deck>> {
    // All fields are checked before any write, so a rejected request changes nothing.
    let name = change.name.as_deref().map(check_name).transpose()?;
    let format = change
        .format
        .as_deref()
        .map(|f| check_format(Some(f)))
        .transpose()?;
    let tags = change.tags.as_deref().map(check_tags).transpose()?;
    // An address sets the chosen art and an empty string clears it; both are checked here, so a
    // refused address changes nothing.
    let cover: Option<Option<String>> = match change.cover.as_deref() {
        None => None,
        Some("") => Some(None),
        Some(cover) => {
            check_cover(cover)?;
            Some(Some(cover.to_owned()))
        }
    };
    // Only name and format move the deck in the owner's list; tags and the chosen art leave it
    // be.
    let touched = name.is_some() || format.is_some();
    // Another's deck, or one that does not exist, answers not found before anything is written.
    owned(&state, session.user_id, id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    if let Some(name) = name {
        sqlx::query!(
            "UPDATE decks SET name = ? WHERE id = ? AND user_id = ?",
            name,
            id,
            session.user_id
        )
        .execute(&mut *tx)
        .await?;
    }
    if let Some(format) = format {
        sqlx::query!(
            "UPDATE decks SET format = ? WHERE id = ? AND user_id = ?",
            format,
            id,
            session.user_id
        )
        .execute(&mut *tx)
        .await?;
    }
    if let Some(cover) = cover {
        sqlx::query!(
            "UPDATE decks SET cover = ? WHERE id = ? AND user_id = ?",
            cover,
            id,
            session.user_id
        )
        .execute(&mut *tx)
        .await?;
    }
    if let Some(tags) = tags {
        // The whole new list replaces the old one.
        sqlx::query!("DELETE FROM deck_tags WHERE deck_id = ?", id)
            .execute(&mut *tx)
            .await?;
        for tag in &tags {
            sqlx::query!(
                "INSERT INTO deck_tags (deck_id, tag) VALUES (?, ?)",
                id,
                tag
            )
            .execute(&mut *tx)
            .await?;
        }
    }
    // Only name and format move the deck in the owner's list; tags and the chosen art leave it
    // be.
    if touched {
        moved(&mut tx, id).await?;
    }
    tx.commit().await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Removed {
    removed: bool,
}

#[utoipa::path(delete, path = "/api/decks/{id}", params(("id" = i64, Path)), responses((status = OK, body = Removed)))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Removed>> {
    let mut tx = crate::db::begin(&state.db).await?;
    sqlx::query!(
        "DELETE FROM prints WHERE deck_id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .execute(&mut *tx)
    .await?;
    let done = sqlx::query!(
        "DELETE FROM decks WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(Removed { removed: true }))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Import {
    text: String,
}

/// A pasted list read line by line, held to the limit of lines at once.
fn parse_pasted(text: &str) -> AppResult<decklist::Parsed> {
    let parsed = decklist::parse(text);
    if parsed.lines.len() + parsed.unreadable.len() > IMPORT_MAX_LINES {
        return Err(AppError::bad(format!(
            "At most {IMPORT_MAX_LINES} lines at once"
        )));
    }
    Ok(parsed)
}

/// Adds a pasted list to the deck. A card already on the same board gains the copies; every line
/// that cannot be read or matched is kept with its reason.
#[utoipa::path(post, path = "/api/decks/{id}/import", params(("id" = i64, Path)), request_body = Import, responses((status = OK, body = Deck)))]
pub async fn import(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<Import>,
) -> AppResult<Json<Deck>> {
    // Another's deck, or one that does not exist, answers not found before a single line is read.
    owned(&state, session.user_id, id).await?;
    let parsed = parse_pasted(&body.text)?;
    let resolved = scryfall::resolve(&state.outside, &parsed.lines, scryfall::By::Name).await?;
    let auto = auto_tokens(&state).await?;
    let mut misses: Vec<(String, String)> = parsed
        .unreadable
        .into_iter()
        .map(|u| (u.text, u.reason))
        .collect();
    // Work out each line's board and each card's identity without writing anything, so the deck's
    // limit on different cards can be checked before a single card is kept.
    let mut picked: Vec<(&Line, Board, &Value)> = Vec::new();
    let mut identities: Vec<String> = Vec::new();
    let mut makers: Vec<Value> = Vec::new();
    for (line, outcome) in parsed.lines.iter().zip(&resolved) {
        match outcome {
            Ok(card) => {
                // A token belongs on the Tokens board however it was named.
                let board = if scryfall::is_token(card) {
                    Board::Tokens
                } else {
                    line.board
                };
                picked.push((line, board, card));
                identities.push(card_identity(card));
                if auto && board != Board::Tokens && board != Board::Maybe {
                    makers.push(card.clone());
                }
            }
            Err(reason) => misses.push((line.text.clone(), reason.clone())),
        }
    }
    // The limit on different cards: refused whole, before anything is written.
    let existing = deck_identities(&state, id).await?;
    check_card_limit(&existing, identities.into_iter())?;
    let mut tx = crate::db::begin(&state.db).await?;
    let mut matched = Vec::with_capacity(picked.len());
    // The cards are kept inside the deck's transaction, saved together with its lines in one group
    // of writes rather than a disk wait per card.
    for (line, board, card) in picked {
        matched.push((line, board, scryfall::keep(&mut *tx, card).await?));
    }
    // A card added to the commander or main board makes the owner the deck's author.
    if matched
        .iter()
        .any(|(_, board, _)| matches!(board, Board::Commander | Board::Main))
    {
        author_is_owner(&mut tx, id).await?;
    }
    // The time of change is written in the same step as the cards, so a refused import does not
    // move the deck to the top of the list.
    moved(&mut tx, id).await?;
    add_lines(&mut tx, id, matched, misses).await?;
    tx.commit().await?;
    // The cards are saved; failing to add tokens now must not fail the request, a retry would
    // double their quantities. The deck's Tokens button is the way to fetch them again.
    if let Err(e) = add_tokens(&state, id, &makers).await {
        tracing::warn!("deck {id}: tokens after import: {e}");
    }
    Ok(Json(load(&state, session.user_id, id).await?))
}

/// Makes a deck of `user_id` from these cards: checks the limit on different cards, keeps them,
/// writes the deck and its cards in one transaction, and answers the deck. `author` is the deck's
/// author as held, nothing for the owner. The tokens the cards make are added afterwards the way a
/// pasted list adds them, and only when the user's automatic tokens setting is on; a token failure
/// after the deck is saved does not lose the deck. Shared by the share import and the precons.
pub(crate) async fn make_deck(
    state: &AppState,
    user_id: i64,
    name: String,
    format: Option<String>,
    author: Option<String>,
    cards: Vec<(Line, Board, Value)>,
    misses: Vec<(String, String)>,
) -> AppResult<Deck> {
    // A new deck holds nothing yet, so the limit is the cards themselves; refused whole before
    // anything is written.
    check_card_limit(
        &HashSet::new(),
        cards.iter().map(|(_, _, c)| card_identity(c)),
    )?;
    let auto = auto_tokens(state).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let mut makers = Vec::new();
    let mut matched = Vec::with_capacity(cards.len());
    // The cards are kept inside the deck's transaction, so the deck and its cards are one group of
    // writes saved together rather than a disk wait per card.
    for (line, board, card) in &cards {
        matched.push((line, *board, scryfall::keep(&mut *tx, card).await?));
        if auto {
            makers.push(card.clone());
        }
    }
    let at = now();
    // A deck made from a share code or a precon names printings, so it remembers its pictures and
    // is marked for the refresh that brings them to the default.
    let id = sqlx::query_scalar!(
        r#"INSERT INTO decks (name, format, user_id, author, created_at, updated_at, old_pictures) VALUES (?, ?, ?, ?, ?, ?, 1) RETURNING id AS "id!""#,
        name,
        format,
        user_id,
        author,
        at,
        at
    )
    .fetch_one(&mut *tx)
    .await?;
    add_lines(&mut tx, id, matched, misses).await?;
    tx.commit().await?;
    // The cards are saved; failing to add tokens now must not fail the request, a retry would
    // double their quantities. The deck's Tokens button is the way to fetch them again.
    if let Err(e) = add_tokens(state, id, &makers).await {
        tracing::warn!("deck {id}: tokens after import: {e}");
    }
    load(state, user_id, id).await
}

/// One card of a pasted list that counts: its copies, the board it was pasted under and the card.
#[derive(Serialize, utoipa::ToSchema)]
pub struct CompareCard {
    quantity: i64,
    board: Board,
    card: CardView,
}
/// A line of the pasted list that was not read or not matched, with the reason.
#[derive(Serialize, utoipa::ToSchema)]
pub struct CompareLine {
    text: String,
    reason: String,
}
/// What Compare answers with: the pasted list as cards, and the lines that could not join it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Comparison {
    /// The pasted cards on the commander and main boards; tokens never count.
    cards: Vec<CompareCard>,
    /// Lines Scryfall could not match, with the reason.
    misses: Vec<CompareLine>,
    /// Lines the parser could not read, with the reason.
    unreadable: Vec<CompareLine>,
}
/// The boards a compare counts, on both sides: the commander and the main board.
fn counted_board(board: Board) -> bool {
    matches!(board, Board::Commander | Board::Main)
}
/// The comparison from the parsed list and what Scryfall made of each line. Pure, so a test can
/// reach it without a deck or the outside.
fn comparison(
    lines: &[decklist::Line],
    outcomes: &[scryfall::Resolved],
    unreadable: &[decklist::Unreadable],
) -> Comparison {
    let mut cards = Vec::new();
    let mut misses = Vec::new();
    for (line, outcome) in lines.iter().zip(outcomes) {
        match outcome {
            // Tokens never count, however they were named; side and maybe boards do not count.
            Ok(card) if counted_board(line.board) && !scryfall::is_token(card) => {
                cards.push(CompareCard {
                    quantity: i64::from(line.quantity),
                    board: line.board,
                    card: scryfall::view(card),
                });
            }
            Ok(_) => {}
            Err(reason) => misses.push(CompareLine {
                text: line.text.clone(),
                reason: reason.clone(),
            }),
        }
    }
    Comparison {
        cards,
        misses,
        unreadable: unreadable
            .iter()
            .map(|u| CompareLine {
                text: u.text.clone(),
                reason: u.reason.clone(),
            })
            .collect(),
    }
}
/// Looks a pasted list up on Scryfall, the way an import does, and answers with the cards to
/// compare with. It writes nothing to any deck. The list is read with the same parser an import
/// uses and held to its line limit; only the owner can compare.
#[utoipa::path(post, path = "/api/decks/{id}/compare", params(("id" = i64, Path)), request_body = Import, responses((status = OK, body = Comparison)))]
pub async fn compare(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<Import>,
) -> AppResult<Json<Comparison>> {
    // owned asks only whether the deck is the session user's, and another's id answers not found
    // before a single line is looked up; the deck's cards are not read for this.
    owned(&state, session.user_id, id).await?;
    let parsed = parse_pasted(&body.text)?;
    let resolved = scryfall::resolve(&state.outside, &parsed.lines, scryfall::By::Name).await?;
    Ok(Json(comparison(
        &parsed.lines,
        &resolved,
        &parsed.unreadable,
    )))
}

/// Puts the tokens and emblems these cards make on the deck's Tokens board, each different one
/// told apart by its oracle id, leaving out any the deck already holds. Shared by the Tokens
/// button, the share import and the precons, which add tokens the same way a pasted list does.
pub(crate) async fn add_tokens(state: &AppState, id: i64, makers: &[Value]) -> AppResult<()> {
    // The tokens and emblems the deck already holds on the Tokens board, told apart by oracle id.
    let have: HashSet<String> = sqlx::query_scalar!(
        r#"SELECT COALESCE(c.oracle_id, c.scryfall_id) AS "have!: String"
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? AND dc.board = 'tokens'"#,
        id
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();
    // Every different printing the makers link, in the order the makers come.
    let mut part_ids: Vec<String> = Vec::new();
    let mut part_seen: HashSet<String> = HashSet::new();
    for maker in makers {
        for (part_id, _name) in scryfall::made_parts(maker) {
            if part_seen.insert(part_id.clone()) {
                part_ids.push(part_id);
            }
        }
    }
    if part_ids.is_empty() {
        return Ok(());
    }
    let tokens = scryfall::by_ids(&state.outside, &part_ids, false).await?;
    let by_id: HashMap<&str, &Value> = tokens
        .iter()
        .filter_map(|t| scryfall::id_of(t).map(|id| (id, t)))
        .collect();
    // The ones to add: not already on the board, and each oracle id once, the first printing each
    // links in the order the makers come. Two printings of one token are one; two different tokens
    // with one name are two.
    let mut wanted: Vec<&Value> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for maker in makers {
        for (part_id, _name) in scryfall::made_parts(maker) {
            let Some(card) = by_id.get(part_id.as_str()) else {
                continue;
            };
            let key = scryfall::oracle_id(card)
                .unwrap_or(part_id.as_str())
                .to_owned();
            if have.contains(&key) || !seen.insert(key) {
                continue;
            }
            wanted.push(card);
        }
    }
    if wanted.is_empty() {
        return Ok(());
    }
    // The limit on different cards: tokens that would take the deck past it are refused whole.
    let existing = deck_identities(state, id).await?;
    check_card_limit(&existing, wanted.iter().copied().map(card_identity))?;
    let mut kept = Vec::with_capacity(wanted.len());
    for t in &wanted {
        kept.push(scryfall::keep(&state.db, t).await?);
    }
    let mut tx = crate::db::begin(&state.db).await?;
    for scryfall_id in kept {
        sqlx::query!(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
             VALUES (?, 'tokens', 1, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards WHERE deck_id = ? AND board = 'tokens'))",
            id,
            scryfall_id,
            id
        )
        .execute(&mut *tx)
        .await?;
    }
    // The time of change is written in the same step as the tokens, so the deck moves only when
    // tokens were in fact added.
    moved(&mut tx, id).await?;
    tx.commit().await?;
    Ok(())
}

/// Adds the tokens the deck's commander, mainboard and sideboard make.
#[utoipa::path(post, path = "/api/decks/{id}/tokens", params(("id" = i64, Path)), responses((status = OK, body = Deck)))]
pub async fn tokens(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Deck>> {
    // Another's deck, or one that does not exist, answers not found; the time of change is written
    // by add_tokens only when tokens were in fact added, so an empty one leaves the deck be.
    owned(&state, session.user_id, id).await?;
    let rows = sqlx::query_scalar!(
        "SELECT c.data FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
         WHERE dc.deck_id = ? AND dc.board IN ('commander', 'main', 'side')",
        id
    )
    .fetch_all(&state.db)
    .await?;
    let makers: Vec<Value> = rows
        .iter()
        .filter_map(|d| serde_json::from_str(d).ok())
        .collect();
    add_tokens(&state, id, &makers).await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

/// Brings a deck up to date: the pictures it still remembers are looked up by name, and the cards
/// whose data is a week old are asked for again. The page calls it after it has shown the deck;
/// the owner's alone. It answers the whole deck when something was written, and 204 when there
/// was nothing to do, and it changes neither the time of change nor the author.
#[utoipa::path(
    post,
    path = "/api/decks/{id}/refresh",
    params(("id" = i64, Path)),
    responses((status = OK, body = Deck), (status = NO_CONTENT))
)]
pub async fn refresh(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Response> {
    // Another's deck, or one that does not exist, answers not found before anything is done.
    owned(&state, session.user_id, id).await?;
    // A deck being refreshed: this request answers at once and the one running carries on.
    let Some(guard) = state.refreshing.claim(id) else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let st = state.clone();
    let user_id = session.user_id;
    // The work runs in a task of its own, so a page closed halfway does not stop it; this request
    // waits for it to answer. The guard rides along in the task, so the deck is given back when
    // the work finishes, even if the work panics.
    let work = tokio::spawn(async move {
        let _guard = guard;
        refresh_deck(&st, user_id, id).await
    });
    match work.await {
        Ok(out) => out,
        Err(e) => Err(AppError::Internal(format!(
            "the refresh of deck {id} did not finish: {e}"
        ))),
    }
}

/// One row of the deck as the refresh's work began: its number, printing, and card read.
struct RefreshRow {
    id: i64,
    scryfall_id: String,
    name: String,
    data: Value,
}

/// The pictures pass: every card that is no token is looked up by its name, and the row takes the
/// answer when it is the same card; a card not found or another card stays as it is. Answers the
/// new printing each row may take by its number, as the printing it held and the one it takes, and
/// the found cards to keep.
async fn refresh_pictures(
    state: &AppState,
    rows: &[RefreshRow],
) -> AppResult<(HashMap<i64, (String, String)>, Vec<Value>)> {
    let mut picture_map: HashMap<i64, (String, String)> = HashMap::new();
    let mut found_cards: Vec<Value> = Vec::new();
    let mut asked: Vec<(usize, String)> = Vec::new();
    for (i, r) in rows.iter().enumerate() {
        if !scryfall::is_token(&r.data) {
            asked.push((i, r.name.clone()));
        }
    }
    let lines: Vec<Line> = asked
        .iter()
        .map(|(_, name)| Line::named(name, Board::Main))
        .collect();
    let resolved = scryfall::resolve(&state.outside, &lines, scryfall::By::Name).await?;
    for ((i, _name), outcome) in asked.iter().zip(&resolved) {
        let Ok(found) = outcome else { continue };
        let r = &rows[*i];
        let Some(found_id) = scryfall::id_of(found) else {
            continue;
        };
        if found_id == r.scryfall_id.as_str() {
            continue; // The row already holds this printing.
        }
        // The same card: the answer's oracle id is the row card's own.
        let row_oracle = scryfall::oracle_id(&r.data);
        if row_oracle.is_none() || row_oracle != scryfall::oracle_id(found) {
            continue;
        }
        picture_map.insert(r.id, (r.scryfall_id.clone(), found_id.to_owned()));
        found_cards.push(found.clone());
    }
    Ok((picture_map, found_cards))
}

/// The writing step of a refresh, inside its transaction. The deck's rows are read again here, as
/// they are now, since the user may edit between the work's reading and this writing: a row the
/// user removed is not touched, one moved to another board joins on its new board. Each row that
/// still holds the card it held gets its new printing; then the rows that are the same card on the
/// same board join, the smallest id staying with the copies together at most 999.
async fn refresh_write(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: i64,
    picture_map: &HashMap<i64, (String, String)>,
) -> AppResult<()> {
    let now_rows = sqlx::query!(
        r#"SELECT dc.id AS "id!", dc.board, dc.scryfall_id AS "scryfall_id!",
                  c.ident AS "ident!: String"
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? ORDER BY dc.id"#,
        id
    )
    .fetch_all(&mut **tx)
    .await?;
    // Give each row that still holds the card it held its new printing.
    for (row_id, (orig, new)) in picture_map {
        sqlx::query!(
            "UPDATE deck_cards SET scryfall_id = ? WHERE id = ? AND scryfall_id = ?",
            new,
            row_id,
            orig
        )
        .execute(&mut **tx)
        .await?;
    }
    // Join the rows that are now the same card on the same board. The rows are in id order, so
    // the first of a group is the smallest id and the one that stays.
    let mut groups: HashMap<(String, String), Vec<i64>> = HashMap::new();
    for r in &now_rows {
        groups
            .entry((r.board.clone(), r.ident.clone()))
            .or_default()
            .push(r.id);
    }
    for ids in groups.values() {
        if let Some((survivor, gone)) = ids.split_first() {
            for &g in gone {
                sqlx::query!(
                    r#"UPDATE deck_cards SET quantity = MIN(quantity + (SELECT COALESCE(quantity, 0) FROM deck_cards WHERE id = ?), 999)
                       WHERE id = ?"#,
                    g,
                    survivor
                )
                .execute(&mut **tx)
                .await?;
                sqlx::query!("DELETE FROM deck_cards WHERE id = ?", g)
                    .execute(&mut **tx)
                    .await?;
            }
        }
    }
    Ok(())
}

/// The refresh's work: the pictures and the old data, every ask made before anything is written,
/// and the deck answered whole when something was written and 204 when there was nothing to do.
async fn refresh_deck(state: &AppState, user_id: i64, id: i64) -> AppResult<Response> {
    // The deck may have gone while the request waited its turn.
    owned(state, user_id, id).await?;
    let old_pictures: i64 = sqlx::query_scalar!("SELECT old_pictures FROM decks WHERE id = ?", id)
        .fetch_one(&state.db)
        .await?;
    // The deck's rows as the work began, in id order, each with its card read.
    let rows: Vec<RefreshRow> = sqlx::query!(
        r#"SELECT dc.id AS "id!", dc.scryfall_id AS "scryfall_id!", c.name AS "name!", c.data AS "data!"
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? ORDER BY dc.id"#,
        id
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| {
        Ok(RefreshRow {
            id: r.id,
            scryfall_id: r.scryfall_id,
            name: r.name,
            data: serde_json::from_str(&r.data).map_err(|e| AppError::Internal(e.to_string()))?,
        })
    })
    .collect::<AppResult<Vec<_>>>()?;

    let mut picture_map: HashMap<i64, (String, String)> = HashMap::new();
    let mut found_cards: Vec<Value> = Vec::new();
    if old_pictures == 1 {
        (picture_map, found_cards) = refresh_pictures(state, &rows).await?;
    }

    // The prices: every card whose data is a week old is asked for again by its id, however old
    // the kept answer is, for the outside store's answers live a week too.
    let cutoff = now() - 7 * DAY;
    let aged: Vec<String> = sqlx::query_scalar!(
        r#"SELECT DISTINCT dc.scryfall_id
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? AND c.fetched_at < ?"#,
        id,
        cutoff
    )
    .fetch_all(&state.db)
    .await?;
    let refreshed: Vec<Value> = if aged.is_empty() {
        Vec::new()
    } else {
        scryfall::by_ids(&state.outside, &aged, true).await?
    };

    // Every ask is answered; now the deck is written. The printings the pictures took and the
    // cards asked for again are kept, the way every kept card is kept.
    for card in found_cards.iter().chain(refreshed.iter()) {
        scryfall::keep(&state.db, card).await?;
    }
    let written = old_pictures == 1 || !aged.is_empty();
    let mut tx = crate::db::begin(&state.db).await?;
    refresh_write(&mut tx, id, &picture_map).await?;

    // An id Scryfall no longer answers gets the time it was asked, so it is not asked at every
    // opening.
    let answered: HashSet<&str> = refreshed.iter().filter_map(scryfall::id_of).collect();
    let at = now();
    for sid in &aged {
        if !answered.contains(sid.as_str()) {
            sqlx::query!(
                "UPDATE cards SET fetched_at = ? WHERE scryfall_id = ?",
                at,
                sid
            )
            .execute(&mut *tx)
            .await?;
        }
    }
    if old_pictures == 1 {
        sqlx::query!("UPDATE decks SET old_pictures = 0 WHERE id = ?", id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    if written {
        Ok(Json(load(state, user_id, id).await?).into_response())
    } else {
        Ok(StatusCode::NO_CONTENT.into_response())
    }
}

/// A token or an emblem the deck's cards make, as Scryfall links it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct NeededToken {
    /// The exact printing it shows, read whole, the one the first card in deck order links.
    card: CardView,
    /// The names of the deck's cards that make it, each once, in deck order.
    from: Vec<String>,
}

/// The tokens and emblems the deck's commander, main and side boards make, each as the exact
/// printing Scryfall links, with the deck's cards that make it. Any signed-in user reads any deck;
/// the deck itself is never changed and its own Tokens board is not looked at.
#[utoipa::path(
    get,
    path = "/api/decks/{id}/needed-tokens",
    params(("id" = i64, Path)),
    responses((status = OK, body = [NeededToken]))
)]
pub async fn needed_tokens(
    State(state): State<AppState>,
    axum::Extension(_session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<NeededToken>>> {
    // Any signed-in user reads any deck, the way reading one does; an id that does not exist
    // answers the same not found.
    let known: Option<i64> = sqlx::query_scalar!("SELECT id FROM decks WHERE id = ?", id)
        .fetch_optional(&state.db)
        .await?;
    if known.is_none() {
        return Err(AppError::NotFound);
    }
    // The cards that make tokens, in deck order: commander, main, side, then position.
    let rows = sqlx::query_scalar!(
        r#"SELECT c.data FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           WHERE dc.deck_id = ? AND dc.board IN ('commander', 'main', 'side')
           ORDER BY dc.board, dc.position"#,
        id
    )
    .fetch_all(&state.db)
    .await?;
    let makers: Vec<Value> = rows
        .iter()
        .map(|d| serde_json::from_str(d).map_err(|e| AppError::Internal(e.to_string())))
        .collect::<AppResult<_>>()?;
    // Every printing the deck's cards link, each once, in the order the first card links it.
    let mut wanted: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for maker in &makers {
        for (part, _) in scryfall::made_parts(maker) {
            if seen.insert(part.clone()) {
                wanted.push(part);
            }
        }
    }
    // A deck that makes nothing asks Scryfall nothing.
    if wanted.is_empty() {
        return Ok(Json(Vec::new()));
    }
    // The kept ones read from the cards table; the rest are asked of Scryfall and kept, so the
    // next call reads them from the table and asks nothing.
    let printings: BTreeSet<String> = wanted.iter().cloned().collect();
    let mut resolved: HashMap<String, Value> =
        crate::prints::card_values(&state, &printings).await?;
    let missing: Vec<String> = wanted
        .iter()
        .filter(|part| !resolved.contains_key(*part))
        .cloned()
        .collect();
    if !missing.is_empty() {
        for card in &scryfall::by_ids(&state.outside, &missing, false).await? {
            let id = scryfall::keep(&state.db, card).await?;
            resolved.insert(id, card.clone());
        }
    }
    // Linked by one card however many printings: the first card in deck order shows its printing,
    // keyed by the token's oracle id. Two printings of one token are one entry, and two different
    // tokens with the same name are two.
    let mut tokens: Vec<NeededToken> = Vec::new();
    let mut first_of: HashMap<String, usize> = HashMap::new();
    for maker in &makers {
        let name = maker
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        for (part, _) in scryfall::made_parts(maker) {
            // Scryfall returned no card for a linked printing: nothing to show, it stays out.
            let Some(data) = resolved.get(&part) else {
                continue;
            };
            let key = scryfall::oracle_id(data)
                .unwrap_or(part.as_str())
                .to_owned();
            if !first_of.contains_key(&key) {
                tokens.push(NeededToken {
                    card: scryfall::view(data),
                    from: Vec::new(),
                });
                first_of.insert(key.clone(), tokens.len() - 1);
            }
            let at = first_of[&key];
            // The cards that make it, each once, in deck order.
            if !tokens[at].from.contains(&name) {
                tokens[at].from.push(name.clone());
            }
        }
    }
    // Sorted by token name, then rules text.
    tokens.sort_by(|a, b| {
        (a.card.name.as_str(), a.card.oracle_text.as_str())
            .cmp(&(b.card.name.as_str(), b.card.oracle_text.as_str()))
    });
    Ok(Json(tokens))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CardChange {
    quantity: Option<i64>,
    board: Option<Board>,
}

/// Puts resolved lines in a deck, each a printing on a board, and keeps the lines that matched
/// nothing as misses. A card already on the board gains its copies: the same card is the same
/// `scryfall_id`, or the same `oracle_id` when neither card is a token, so the copies of one card
/// on one board join however it is printed.
pub(crate) async fn add_lines(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: i64,
    matched: Vec<(&Line, Board, String)>,
    misses: Vec<(String, String)>,
) -> AppResult<()> {
    for (line, board, scryfall_id) in matched {
        let board = board.key();
        let quantity = i64::from(line.quantity);
        // One row per card on a board: a row that already holds the same card gains its copies.
        // The two cards are the same when their Scryfall ids match, or their oracle ids match and
        // neither is a token. The oracle id is compared before any JSON is read, so a card's data
        // is opened only for a row whose oracle id could match it.
        let added = sqlx::query!(
            r#"UPDATE deck_cards SET quantity = MIN(quantity + ?, 999)
               WHERE id = (SELECT MIN(dc.id)
                           FROM deck_cards dc
                           JOIN cards c ON c.scryfall_id = dc.scryfall_id
                           JOIN cards ci ON ci.scryfall_id = ?
                           WHERE dc.deck_id = ? AND dc.board = ?
                             AND (dc.scryfall_id = ci.scryfall_id
                                  OR (ci.oracle_id = c.oracle_id AND ci.ident = c.ident)))"#,
            quantity,
            scryfall_id,
            id,
            board
        )
        .execute(&mut **tx)
        .await?;
        if added.rows_affected() == 0 {
            sqlx::query!(
                "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, category, position)
                 VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards WHERE deck_id = ? AND board = ?))",
                id,
                board,
                quantity,
                scryfall_id,
                line.category,
                id,
                board
            )
            .execute(&mut **tx)
            .await?;
        }
    }
    for (line, reason) in misses {
        sqlx::query!(
            "INSERT INTO deck_misses (deck_id, line, reason) VALUES (?, ?, ?)",
            id,
            line,
            reason
        )
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Merges two rows of one deck and board: `row`'s copies join `other`'s, capped at 999, and
/// `row` goes. One printing holds one row per deck and board.
async fn merge_rows(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    row: i64,
    other: i64,
) -> AppResult<()> {
    sqlx::query!(
        "UPDATE deck_cards SET quantity = MIN(quantity + (SELECT quantity FROM deck_cards WHERE id = ?), 999) WHERE id = ?",
        row,
        other
    )
    .execute(&mut **tx)
    .await?;
    sqlx::query!("DELETE FROM deck_cards WHERE id = ?", row)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[utoipa::path(
    patch,
    path = "/api/decks/{id}/cards/{card_id}",
    params(("id" = i64, Path), ("card_id" = i64, Path)),
    request_body = CardChange,
    responses((status = OK, body = Deck))
)]
pub async fn update_card(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path((id, card_id)): Path<(i64, i64)>,
    Json(change): Json<CardChange>,
) -> AppResult<Json<Deck>> {
    // Another's deck, or one that does not exist, answers not found before any change is read.
    owned(&state, session.user_id, id).await?;
    // The board and quantity the card holds today, before any change lands.
    let current = card_state(&state, card_id, id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    if let Some(q) = change.quantity {
        if !(1..=999).contains(&q) {
            return Err(AppError::bad("Quantity must be 1 to 999"));
        }
        let done = sqlx::query!(
            "UPDATE deck_cards SET quantity = ? WHERE id = ? AND deck_id = ?",
            q,
            card_id,
            id
        )
        .execute(&mut *tx)
        .await?;
        if done.rows_affected() == 0 {
            return Err(AppError::NotFound);
        }
    }
    if let Some(board) = change.board {
        move_to_board(&mut tx, card_id, id, board.key()).await?;
    }
    // A count or board change that lands on the commander or main board makes the owner the
    // deck's author, whatever the code it was imported from held.
    if author_moves_to_owner(current.as_ref(), &change) {
        author_is_owner(&mut tx, id).await?;
    }
    // The time of change is written in the same step as the cards, so a refused change does not
    // move the deck to the top of the list.
    moved(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[utoipa::path(
    delete,
    path = "/api/decks/{id}/cards/{card_id}",
    params(("id" = i64, Path), ("card_id" = i64, Path)),
    responses((status = OK, body = Deck))
)]
pub async fn remove_card(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path((id, card_id)): Path<(i64, i64)>,
) -> AppResult<Json<Deck>> {
    // Another's deck, or one that does not exist, answers not found before anything is removed.
    owned(&state, session.user_id, id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    // The board the card sits on: removing one from the commander or main board makes the owner
    // the deck's author.
    let board = sqlx::query_scalar!(
        "SELECT board FROM deck_cards WHERE id = ? AND deck_id = ?",
        card_id,
        id
    )
    .fetch_optional(&mut *tx)
    .await?;
    let done = sqlx::query!(
        "DELETE FROM deck_cards WHERE id = ? AND deck_id = ?",
        card_id,
        id
    )
    .execute(&mut *tx)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    if board.is_some_and(|b| commander_or_main(&b)) {
        author_is_owner(&mut tx, id).await?;
    }
    // The time of change is written in the same step as the removal, so the deck moves only when
    // a card was in fact removed.
    moved(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[utoipa::path(
    delete,
    path = "/api/decks/{id}/misses/{miss_id}",
    params(("id" = i64, Path), ("miss_id" = i64, Path)),
    responses((status = OK, body = Deck))
)]
pub async fn dismiss_miss(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path((id, miss_id)): Path<(i64, i64)>,
) -> AppResult<Json<Deck>> {
    // Another's deck, or one that does not exist, answers not found.
    owned(&state, session.user_id, id).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let done = sqlx::query!(
        "DELETE FROM deck_misses WHERE id = ? AND deck_id = ?",
        miss_id,
        id
    )
    .execute(&mut *tx)
    .await?;
    // The time of change is written in the same step as the removal, so the deck moves only when
    // a miss was in fact removed.
    if done.rows_affected() > 0 {
        moved(&mut tx, id).await?;
    }
    tx.commit().await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct DeckUse {
    deck_id: i64,
    name: String,
    board: String,
    quantity: i64,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct PrintUse {
    print_id: i64,
    name: String,
    copies: usize,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Usage {
    decks: Vec<DeckUse>,
    prints: Vec<PrintUse>,
}

/// Where a card is used in Aethertap, any printing of it: each deck and board, and each print.
#[utoipa::path(get, path = "/api/cards/{oracle_id}/usage", params(("oracle_id" = String, Path)), responses((status = OK, body = Usage)))]
pub async fn usage(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(oracle_id): Path<String>,
) -> AppResult<Json<Usage>> {
    let valid = !oracle_id.is_empty()
        && oracle_id.len() <= 64
        && oracle_id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if !valid {
        return Err(AppError::NotFound);
    }
    let decks = sqlx::query_as!(
        DeckUse,
        r#"SELECT d.id AS "deck_id!", d.name, dc.board, SUM(dc.quantity) AS "quantity!: i64"
           FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
           JOIN decks d ON d.id = dc.deck_id
           WHERE c.oracle_id = ? AND d.user_id = ?
           GROUP BY d.id, dc.board ORDER BY d.name, dc.board"#,
        oracle_id,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    let printings: HashSet<String> = sqlx::query_scalar!(
        "SELECT scryfall_id FROM cards WHERE oracle_id = ?",
        oracle_id
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();
    let rows = sqlx::query!(
        r#"SELECT id AS "id!", name, slots FROM prints
           WHERE user_id = ? AND received IS NULL ORDER BY name"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    let mut prints = Vec::new();
    for r in rows {
        let slots: Vec<Option<crate::prints::Slot>> =
            serde_json::from_str(&r.slots).map_err(|e| AppError::Internal(e.to_string()))?;
        let copies = slots
            .iter()
            .flatten()
            .filter(|s| printings.contains(&s.card))
            .count();
        if copies > 0 {
            prints.push(PrintUse {
                print_id: r.id,
                name: r.name,
                copies,
            });
        }
    }
    Ok(Json(Usage { decks, prints }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A card as Scryfall answers it, with just what the comparison reads of it.
    fn card(name: &str, layout: &str, type_line: &str) -> Value {
        json!({ "id": name.to_lowercase().replace(' ', "-"), "name": name, "layout": layout, "type_line": type_line })
    }

    #[tokio::test]
    async fn a_printing_on_two_rows_gains_its_copies_once() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let id = scryfall::keep(&state.db, &card("Sol Ring", "normal", "Artifact"))
            .await
            .unwrap();
        let deck: i64 = sqlx::query_scalar(
            "INSERT INTO decks (name, user_id, created_at, updated_at) VALUES ('Deck', 1, 1, 1) RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        // The printing already sat on two rows of the board.
        for position in 0..2 {
            sqlx::query(
                "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (?, 'main', 1, ?, ?)",
            )
            .bind(deck)
            .bind(&id)
            .bind(position)
            .execute(&state.db)
            .await
            .unwrap();
        }
        let parsed = decklist::parse("1 Sol Ring");
        let mut tx = crate::db::begin(&state.db).await.unwrap();
        let matched = vec![(&parsed.lines[0], Board::Main, id)];
        add_lines(&mut tx, deck, matched, Vec::new()).await.unwrap();
        tx.commit().await.unwrap();
        let held: Vec<i64> = sqlx::query_scalar("SELECT quantity FROM deck_cards ORDER BY id")
            .fetch_all(&state.db)
            .await
            .unwrap();
        assert_eq!(held, vec![2, 1]);
    }

    #[tokio::test]
    async fn a_row_moved_onto_another_adds_its_copies_and_goes() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        let id = scryfall::keep(&state.db, &card("Sol Ring", "normal", "Artifact"))
            .await
            .unwrap();
        let deck: i64 = sqlx::query_scalar(
            "INSERT INTO decks (name, user_id, created_at, updated_at) VALUES ('Deck', 1, 1, 1) RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        // The row that goes: on the commander board.
        let gone: i64 = sqlx::query_scalar(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
             VALUES (?, 'commander', 1, ?, 0) RETURNING id",
        )
        .bind(deck)
        .bind(&id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        // The row that stays, on the main board.
        let kept: i64 = sqlx::query_scalar(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
             VALUES (?, 'main', 1, ?, 0) RETURNING id",
        )
        .bind(deck)
        .bind(&id)
        .fetch_one(&state.db)
        .await
        .unwrap();
        let mut tx = crate::db::begin(&state.db).await.unwrap();
        move_to_board(&mut tx, gone, deck, "main").await.unwrap();
        tx.commit().await.unwrap();
        // One row holds the copies; the row that went is gone.
        let rows: Vec<(String, i64)> =
            sqlx::query_as("SELECT board, quantity FROM deck_cards WHERE deck_id = ? ORDER BY id")
                .bind(deck)
                .fetch_all(&state.db)
                .await
                .unwrap();
        assert_eq!(rows, vec![("main".to_owned(), 2)]);
        assert_eq!(
            kept,
            sqlx::query_scalar::<_, i64>("SELECT id FROM deck_cards")
                .fetch_one(&state.db)
                .await
                .unwrap()
        );
    }

    /// The database's `cards.ident` and `card_identity` are one rule told in two languages.
    #[tokio::test]
    async fn the_database_and_the_code_agree_on_which_card_a_printing_is() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        for card in [
            json!({ "id": "a", "name": "A", "layout": "normal", "type_line": "Artifact", "oracle_id": "o" }),
            json!({ "id": "b", "name": "B", "layout": "token", "type_line": "Artifact", "oracle_id": "o" }),
            json!({ "id": "c", "name": "C", "layout": "double_faced_token", "oracle_id": "o" }),
            json!({ "id": "d", "name": "D", "layout": "normal", "type_line": "Token Creature", "oracle_id": "o" }),
            json!({ "id": "e", "name": "E", "layout": "emblem", "type_line": "Emblem", "oracle_id": "o" }),
            json!({ "id": "f", "name": "F", "layout": "reversible_card", "card_faces": [{ "oracle_id": "o" }] }),
            json!({ "id": "g", "name": "G" }),
        ] {
            let id = scryfall::keep(&state.db, &card).await.unwrap();
            let ident: String = sqlx::query_scalar("SELECT ident FROM cards WHERE scryfall_id = ?")
                .bind(&id)
                .fetch_one(&state.db)
                .await
                .unwrap();
            assert_eq!(ident, card_identity(&card), "{id}");
        }
    }

    /// The refresh writes from the rows as they are when it writes, not as they were when the work
    /// read them: a row the user removed is left alone, one moved to another board joins on its
    /// new board, and a copy the user added counts in the join.
    #[tokio::test]
    async fn the_refresh_writes_from_the_rows_as_they_are_when_it_writes() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        // Three printings of one card and the printing they refresh to, plus a card of their own.
        let sol = |name: &str| {
            json!({ "id": name.to_lowercase().replace(' ', "-"), "name": name,
                   "layout": "normal", "type_line": "Card", "oracle_id": "oracle-sol" })
        };
        let sol_a = scryfall::keep(&state.db, &sol("Sol Ring A")).await.unwrap();
        let sol_b = scryfall::keep(&state.db, &sol("Sol Ring B")).await.unwrap();
        let sol_c = scryfall::keep(&state.db, &sol("Sol Ring C")).await.unwrap();
        let sol_default = scryfall::keep(&state.db, &sol("Sol Ring")).await.unwrap();
        let pyro = scryfall::keep(
            &state.db,
            &json!({ "id": "pyro", "name": "Pyroblast", "layout": "normal",
                     "type_line": "Sorcery", "oracle_id": "oracle-pyro" }),
        )
        .await
        .unwrap();
        let deck: i64 = sqlx::query_scalar(
            "INSERT INTO decks (name, user_id, created_at, updated_at) VALUES ('Deck', 1, 1, 1) RETURNING id",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        let mut row_ids: Vec<i64> = Vec::new();
        for scryfall_id in [&sol_a, &sol_b, &sol_c, &pyro] {
            row_ids.push(
                sqlx::query_scalar(
                    "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (?, 'main', 1, ?, 0) RETURNING id",
                )
                .bind(deck)
                .bind(scryfall_id)
                .fetch_one(&state.db)
                .await
                .unwrap(),
            );
        }
        let [row1, row2, row3, row4] = <[i64; 4]>::try_from(row_ids).unwrap();
        // The pictures the work read before: each sol row gets the default printing.
        let picture_map: HashMap<i64, (String, String)> = [
            (row1, (sol_a.clone(), sol_default.clone())),
            (row2, (sol_b.clone(), sol_default.clone())),
            (row3, (sol_c.clone(), sol_default.clone())),
        ]
        .into_iter()
        .collect();
        // The user edits while the work reads and before it writes: the pyro row goes, one row
        // moves to the sideboard, and one copy is added to the third row.
        sqlx::query("DELETE FROM deck_cards WHERE id = ?")
            .bind(row4)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("UPDATE deck_cards SET board = 'side' WHERE id = ?")
            .bind(row2)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("UPDATE deck_cards SET quantity = 3 WHERE id = ?")
            .bind(row3)
            .execute(&state.db)
            .await
            .unwrap();
        let mut tx = crate::db::begin(&state.db).await.unwrap();
        refresh_write(&mut tx, deck, &picture_map).await.unwrap();
        tx.commit().await.unwrap();
        // Row 1 stays on the main board with row 3's copies joined in; row 2 keeps its own board
        // and its copies, joined with no one; rows 3 and 4 are gone.
        let held: Vec<(i64, String, String, i64)> = sqlx::query_as(
            "SELECT id, board, scryfall_id, quantity FROM deck_cards WHERE deck_id = ? ORDER BY id",
        )
        .bind(deck)
        .fetch_all(&state.db)
        .await
        .unwrap();
        assert_eq!(
            held,
            vec![
                (row1, "main".to_owned(), sol_default.clone(), 4),
                (row2, "side".to_owned(), sol_default, 1),
            ]
        );
    }

    #[test]
    fn only_the_counted_boards_are_returned_and_no_tokens() {
        let parsed = decklist::parse(
            "Commander\n1 Fire // Ice\n\nDeck\n1 Sol Ring\n\n//Sideboard\n1 Ancestral Recall\n\n//Maybeboard\n1 Black Lotus\n\n//Tokens\n1 t:Goblin\n",
        );
        let outcomes: Vec<scryfall::Resolved> = parsed
            .lines
            .iter()
            .map(|l| Ok(card(&l.name, "normal", "Card")))
            .collect();
        let c = comparison(&parsed.lines, &outcomes, &parsed.unreadable);
        let kept: Vec<(&str, &str, i64)> = c
            .cards
            .iter()
            .map(|x| (x.card.name.as_str(), x.board.key(), x.quantity))
            .collect();
        // The commander and the main board stay; the sideboard, the maybeboard and the token
        // line are not there.
        assert_eq!(
            kept,
            vec![("Fire // Ice", "commander", 1), ("Sol Ring", "main", 1)]
        );
        assert!(c.misses.is_empty() && c.unreadable.is_empty());
    }

    #[test]
    fn a_card_that_resolves_to_a_token_never_counts() {
        let parsed = decklist::parse("Deck\n1 Grizzly Bears\n");
        let outcomes = vec![Ok(card("Grizzly Bears", "token", "Token"))];
        let c = comparison(&parsed.lines, &outcomes, &parsed.unreadable);
        assert!(c.cards.is_empty());
    }

    #[test]
    fn misses_and_unreadable_lines_keep_their_reasons() {
        let parsed = decklist::parse("Deck\n1 Sol Ring\n1 Not A Real Card\n0 Broken line\n");
        let outcomes = vec![
            Ok(card("Sol Ring", "normal", "Artifact")),
            Err("No card named Not A Real Card".into()),
        ];
        let c = comparison(&parsed.lines, &outcomes, &parsed.unreadable);
        assert_eq!(c.cards.len(), 1);
        assert_eq!(c.cards[0].quantity, 1);
        assert_eq!(c.misses.len(), 1);
        assert_eq!(c.misses[0].text, "1 Not A Real Card");
        assert_eq!(c.misses[0].reason, "No card named Not A Real Card");
        assert_eq!(c.unreadable.len(), 1);
        assert_eq!(c.unreadable[0].text, "0 Broken line");
        assert_eq!(c.unreadable[0].reason, "Quantity must be 1 to 999");
    }
}
