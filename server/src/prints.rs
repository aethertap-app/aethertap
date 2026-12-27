//! Prints: a deck's cards placed in slots on sheets, with the layout they print with and the art
//! each slot prints.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use axum::Json;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::decklist::Board;
use crate::error::{AppError, AppResult, checked_name};
use crate::export;
use crate::images;
use crate::presets::{self, Sheet};
use crate::received;
use crate::scryfall::{self, CardView};
use crate::time::{now, now_ms};

/// Slots one print may hold; a Commander deck with its tokens is about 120.
const SLOTS_MAX: usize = 2000;
const NAME_MAX: usize = 120;

/// MPC Autofill art chosen for a slot, with what the interface shows about it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MpcArt {
    /// The image's Google Drive id.
    pub id: String,
    pub name: String,
    pub dpi: u32,
    pub source: String,
}

/// One place on a sheet: a card's face, printed from its MPC Autofill art or, when it has none,
/// from its Scryfall picture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
// Unknown fields are allowed on Slot alone: an app offline during the update still sends the old
// `from_scryfall`, and a refused change would be dropped.
pub struct Slot {
    /// The Scryfall printing.
    pub card: String,
    /// 0 for the front, 1 for a double faced card's back.
    #[serde(default)]
    pub face: u8,
    #[serde(default)]
    pub art: Option<MpcArt>,
    /// The user picked this art or the printing themselves, in the art dialog; a search never
    /// changes it.
    #[serde(default)]
    pub by_hand: bool,
    /// The last search found nothing for this card, which still prints its Scryfall picture.
    #[serde(default)]
    pub not_found: bool,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct PrintSummary {
    id: i64,
    name: String,
    deck_id: Option<i64>,
    updated_at: i64,
    /// Slots holding a card.
    cards: usize,
    sheets: usize,
    cover: Option<String>,
    /// How many different cards of the print have no art to print, by the very rule the export
    /// refuses on.
    no_art: usize,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Print {
    id: i64,
    name: String,
    deck_id: Option<i64>,
    updated_at: i64,
    /// The preset the layout came from, if it still exists.
    preset_id: Option<i64>,
    sheet: Sheet,
    /// In order; an empty slot is null and stays empty when printed.
    slots: Vec<Option<Slot>>,
    /// Every printing the slots use, by id.
    cards: BTreeMap<String, CardView>,
    /// How many copies of each of the user's printings they have printed, across all their
    /// prints and printings: counted by oracle id, so two printings of one card show the same
    /// number. A card never printed is not here.
    printed: BTreeMap<String, i64>,
    /// How many copies of each of the user's printings they have exported, across all their
    /// prints and printings, by the very same rule; kept apart from what they have printed.
    /// A card never exported is not here.
    exported: BTreeMap<String, i64>,
    /// Set on a print somebody sent to the user, which they can export but never change.
    received: Option<Received>,
}

/// Who sent a print, and whether it still waits for the user's answer.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Received {
    /// The sender's username; none once their account is gone.
    from: Option<String>,
    waiting: bool,
}

pub(crate) fn parse<T: serde::de::DeserializeOwned>(text: &str) -> AppResult<T> {
    serde_json::from_str(text).map_err(|e| AppError::Internal(e.to_string()))
}

pub(crate) fn json<T: Serialize>(value: &T) -> AppResult<String> {
    serde_json::to_string(value).map_err(|e| AppError::Internal(e.to_string()))
}

pub(crate) fn sheets(slots: usize, sheet: &Sheet) -> usize {
    slots.div_ceil((sheet.columns * sheet.rows) as usize)
}

/// The data of these printings by Scryfall id, asked for at once; one not kept is not in the map.
pub(crate) async fn card_values(
    state: &AppState,
    printings: &BTreeSet<String>,
) -> AppResult<HashMap<String, Value>> {
    let ids = json(printings)?;
    let rows = sqlx::query!(
        r#"SELECT scryfall_id AS "id!", data FROM cards WHERE scryfall_id IN (SELECT value FROM json_each(?))"#,
        ids
    )
    .fetch_all(&state.db)
    .await?;
    let mut out = HashMap::with_capacity(rows.len());
    for r in rows {
        out.insert(r.id, parse(&r.data)?);
    }
    Ok(out)
}

/// A printing Aethertap has kept: its card and its data as Scryfall sent it.
struct Kept {
    /// The card a mark's copies are stored under, and a printing is looked up by: its oracle id, or
    /// the printing's own Scryfall id when the cards table has none, so the printings of one card
    /// count together while a card without an oracle id still counts.
    key: String,
    data: String,
}

/// The kept ones of these printings by id, asked for at once; one not kept is not in the map.
async fn kept(state: &AppState, printings: &BTreeSet<&str>) -> AppResult<BTreeMap<String, Kept>> {
    let ids = json(printings)?;
    let rows = sqlx::query!(
        r#"SELECT scryfall_id AS "id!", COALESCE(oracle_id, scryfall_id) AS "key!: String", data
           FROM cards WHERE scryfall_id IN (SELECT value FROM json_each(?))"#,
        ids
    )
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let card = Kept {
                key: r.key,
                data: r.data,
            };
            (r.id, card)
        })
        .collect())
}

/// The printings the slots name, each once.
fn printings(slots: &[Option<Slot>]) -> BTreeSet<&str> {
    slots.iter().flatten().map(|s| s.card.as_str()).collect()
}

/// The card's copies onto every printing it answers: the card keyed by its oracle id (or its own
/// Scryfall id) answers for each of the card's printings, so two printings of one card show the
/// same number. A card the map holds nothing for is not in the answer.
fn copies_by_printing(
    totals: &BTreeMap<String, i64>,
    cards: &BTreeMap<String, Kept>,
) -> BTreeMap<String, i64> {
    let mut copies = BTreeMap::new();
    for (printing, card) in cards {
        if let Some(count) = totals.get(&card.key) {
            copies.insert(printing.clone(), *count);
        }
    }
    copies
}

/// The copies the user has marked as printed, by the printing they answer. A card they never
/// printed is not in the map.
async fn marked_copies(
    state: &AppState,
    user_id: i64,
    cards: &BTreeMap<String, Kept>,
) -> AppResult<BTreeMap<String, i64>> {
    let marks = sqlx::query!(
        r#"SELECT pmc.card, SUM(pmc.copies) AS "copies!: i64"
           FROM print_marks pm JOIN print_mark_cards pmc ON pmc.mark_id = pm.id
           WHERE pm.user_id = ? GROUP BY pmc.card"#,
        user_id
    )
    .fetch_all(&state.db)
    .await?;
    let totals: BTreeMap<String, i64> = marks.into_iter().map(|m| (m.card, m.copies)).collect();
    Ok(copies_by_printing(&totals, cards))
}

/// The copies the user has exported, by the printing they answer, the very same rule as
/// `marked_copies`: the totals of the exports that finished, kept apart from the marks.
async fn exported_copies(
    state: &AppState,
    user_id: i64,
    cards: &BTreeMap<String, Kept>,
) -> AppResult<BTreeMap<String, i64>> {
    // One row per user and card already, so there is nothing to sum or group.
    let rows = sqlx::query!(
        "SELECT card, copies FROM exported_cards WHERE user_id = ?",
        user_id
    )
    .fetch_all(&state.db)
    .await?;
    let totals: BTreeMap<String, i64> = rows.into_iter().map(|r| (r.card, r.copies)).collect();
    Ok(copies_by_printing(&totals, cards))
}

/// The copies counted by printing, into one total per card: the printings of one card count
/// together under its oracle id, or its own Scryfall id when the cards table has none. What
/// Mark as printed records, and what an export's copies are added under.
pub(crate) async fn copies_by_card(
    state: &AppState,
    counted: BTreeMap<String, i64>,
) -> AppResult<BTreeMap<String, i64>> {
    let known = kept(state, &counted.keys().map(String::as_str).collect()).await?;
    let mut by_card: BTreeMap<String, i64> = BTreeMap::new();
    for (printing, copies) in counted {
        let card = known.get(&printing).map_or(printing, |k| k.key.clone());
        *by_card.entry(card).or_default() += copies;
    }
    Ok(by_card)
}

async fn load(state: &AppState, user_id: i64, id: i64) -> AppResult<Print> {
    let row = sqlx::query!(
        r#"SELECT id, name, deck_id, updated_at, preset_id, sheet, slots, received,
                  (SELECT username FROM users WHERE id = prints.sent_by) AS "from?: String"
           FROM prints WHERE id = ? AND user_id = ?"#,
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let slots: Vec<Option<Slot>> = parse(&row.slots)?;
    let known = kept(state, &printings(&slots)).await?;
    let printed = marked_copies(state, user_id, &known).await?;
    let exported = exported_copies(state, user_id, &known).await?;
    let cards = known
        .into_iter()
        .map(|(id, card)| Ok((id, scryfall::view(&parse(&card.data)?))))
        .collect::<AppResult<_>>()?;
    Ok(Print {
        id: row.id,
        name: row.name,
        deck_id: row.deck_id,
        updated_at: row.updated_at,
        preset_id: row.preset_id,
        sheet: parse(&row.sheet)?,
        slots,
        cards,
        printed,
        exported,
        received: row.received.map(|state| Received {
            from: row.from,
            waiting: state == "waiting",
        }),
    })
}

#[utoipa::path(get, path = "/api/prints", responses((status = OK, body = [PrintSummary])))]
pub async fn list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<PrintSummary>>> {
    let rows = sqlx::query!(
        r#"SELECT id AS "id!", name, deck_id, updated_at, sheet, slots FROM prints
           WHERE user_id = ? AND received IS NULL ORDER BY updated_at DESC"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    // Every printing the prints' slots use, and every card's data, read together: one ask for
    // the covers and for the cards with no art to print alike.
    let mut prints = Vec::with_capacity(rows.len());
    let mut wanted: BTreeSet<String> = BTreeSet::new();
    for r in rows {
        let sheet: Sheet = parse(&r.sheet)?;
        let slots: Vec<Option<Slot>> = parse(&r.slots)?;
        for slot in slots.iter().flatten() {
            wanted.insert(slot.card.clone());
        }
        prints.push((r, sheet, slots));
    }
    let cards = card_values(&state, &wanted).await?;
    let mut out = Vec::with_capacity(prints.len());
    for (r, sheet, slots) in prints {
        // The first card's art: its MPC Autofill scan when it has one, the page cutting the art out.
        let cover = match slots.iter().flatten().next() {
            Some(Slot { art: Some(a), .. }) => Some(images::mpc_image(&a.id, Some(600))),
            Some(s) => cards.get(&s.card).and_then(scryfall::art),
            None => None,
        };
        out.push(PrintSummary {
            id: r.id,
            name: r.name,
            deck_id: r.deck_id,
            updated_at: r.updated_at,
            cards: slots.iter().flatten().count(),
            sheets: sheets(slots.len(), &sheet),
            cover,
            no_art: export::without_art(&slots, &cards).len(),
        });
    }
    Ok(Json(out))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewPrint {
    deck_id: i64,
    /// The boards that go in; ignored when `cards` names the rows.
    #[serde(default)]
    boards: Vec<Board>,
    /// The deck card ids that go in; only those rows, whatever board they are on.
    #[serde(default)]
    cards: Option<Vec<i64>>,
    /// The print's name; the deck's name when absent.
    #[serde(default)]
    name: Option<String>,
}

/// Whether a deck card goes in: the listed ids when `cards` is given, else the rows whose
/// board was chosen.
fn goes_in(id: i64, board: &str, boards: &[Board], cards: Option<&[i64]>) -> bool {
    match cards {
        Some(ids) => ids.contains(&id),
        None => Board::from_key(board).is_some_and(|b| boards.contains(&b)),
    }
}

/// Makes a print of a deck, laid out with the default preset.
#[utoipa::path(post, path = "/api/prints", request_body = NewPrint, responses((status = OK, body = Print)))]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NewPrint>,
) -> AppResult<Json<Print>> {
    // A print of a deck the user does not own answers 404, like an id that does not exist.
    let deck = sqlx::query!(
        "SELECT name FROM decks WHERE id = ? AND user_id = ?",
        body.deck_id,
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if body.cards.as_ref().is_some_and(Vec::is_empty) {
        return Err(AppError::bad("Pick at least one card"));
    }
    let name = body
        .name
        .as_deref()
        .map(|n| checked_name(n, NAME_MAX))
        .transpose()?
        .unwrap_or(deck.name);
    let rows = sqlx::query!(
        r#"SELECT dc.id AS "id!", dc.board, dc.quantity, dc.scryfall_id, c.data FROM deck_cards dc
           JOIN cards c ON c.scryfall_id = dc.scryfall_id WHERE dc.deck_id = ?
           ORDER BY CASE dc.board WHEN 'commander' THEN 0 WHEN 'main' THEN 1 WHEN 'side' THEN 2
                    WHEN 'maybe' THEN 3 ELSE 4 END, dc.position"#,
        body.deck_id
    )
    .fetch_all(&state.db)
    .await?;
    if let Some(ids) = &body.cards {
        let in_deck: HashSet<i64> = rows.iter().map(|r| r.id).collect();
        if !ids.iter().all(|id| in_deck.contains(id)) {
            return Err(AppError::bad("Those cards are not all in this deck"));
        }
    }
    let mut slots = Vec::new();
    for r in rows {
        if !goes_in(r.id, &r.board, &body.boards, body.cards.as_deref()) {
            continue;
        }
        // A double faced card always brings its back: both faces are printed and cut.
        let back = scryfall::has_back(&parse::<Value>(&r.data)?);
        // Checked before the copies are made: a deck may hold any number of a card.
        let copies = usize::try_from(r.quantity).unwrap_or(0);
        let added = copies.saturating_mul(if back { 2 } else { 1 });
        if slots.len().saturating_add(added) > SLOTS_MAX {
            return Err(AppError::bad(format!(
                "At most {SLOTS_MAX} cards in a print"
            )));
        }
        for _ in 0..copies {
            for face in if back { 0..=1 } else { 0..=0 } {
                slots.push(Some(Slot {
                    card: r.scryfall_id.clone(),
                    face,
                    // A new print never carries art: its owner picks it here, and none goes back
                    // to the deck, which always shows Scryfall art.
                    art: None,
                    by_hand: false,
                    not_found: false,
                }));
            }
        }
    }
    // A new print takes the page setup of the preset its owner used last; every slot's art is
    // Scryfall's then, at its own 300 DPI, with the DPI following the art found.
    let (preset_id, sheet) = match presets::last_used(&state.db, session.user_id).await? {
        Some((id, sheet)) => (Some(id), sheet),
        None => (None, Sheet::default()),
    };
    let sheet = Sheet {
        dpi: 300,
        dpi_auto: true,
        ..sheet
    };
    let (sheet, slots_text, at) = (json(&sheet)?, json(&slots)?, now());
    let id = sqlx::query_scalar!(
        r#"INSERT INTO prints (deck_id, user_id, name, preset_id, sheet, slots, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id AS "id!""#,
        body.deck_id,
        session.user_id,
        name,
        preset_id,
        sheet,
        slots_text,
        at,
        at
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[utoipa::path(get, path = "/api/prints/{id}", params(("id" = i64, Path)), responses((status = OK, body = Print)))]
pub async fn get(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Print>> {
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PrintChange {
    name: Option<String>,
    sheet: Option<Sheet>,
    slots: Option<Vec<Option<Slot>>>,
    /// The preset the print now uses; it becomes the one used last.
    preset_id: Option<i64>,
    /// The print's `updated_at` as the page loaded it: when the stored print is newer and holds
    /// something else, the change is refused, so another device's work is not written over. The
    /// name and the queue do not carry it, and without it a change saves as it always did.
    updated_at: Option<i64>,
}

pub(crate) fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn check_slots(slots: &[Option<Slot>]) -> AppResult<()> {
    if slots.len() > SLOTS_MAX {
        return Err(AppError::bad(format!(
            "At most {SLOTS_MAX} slots in a print"
        )));
    }
    for s in slots.iter().flatten() {
        let art_ok = s.art.as_ref().is_none_or(|a| {
            safe_id(&a.id) && a.name.chars().count() <= 200 && a.source.chars().count() <= 100
        });
        if !safe_id(&s.card) || s.face > 1 || !art_ok {
            return Err(AppError::bad("A slot is not valid"));
        }
    }
    Ok(())
}

/// Keeps the data of printings the slots name that Aethertap has not seen yet, such as a printing
/// picked in the art picker.
async fn ensure_cards(state: &AppState, slots: &[Option<Slot>]) -> AppResult<()> {
    let wanted = printings(slots);
    let known = kept(state, &wanted).await?;
    let unknown: Vec<String> = wanted
        .into_iter()
        .filter(|id| !known.contains_key(*id))
        .map(str::to_owned)
        .collect();
    if unknown.is_empty() {
        return Ok(());
    }
    let found = scryfall::by_ids(&state.outside, &unknown, false).await?;
    for card in &found {
        scryfall::keep(&state.db, card).await?;
    }
    if found.len() < unknown.len() {
        return Err(AppError::bad(
            "A slot names a printing Scryfall does not know",
        ));
    }
    Ok(())
}

/// The stored print as the conflict check reads it.
struct Held {
    name: String,
    sheet: String,
    slots: String,
    preset_id: Option<i64>,
}

/// Whether the stored print already holds exactly what the change carries: every field it sends,
/// as the store holds it. A change sent again when the answer to it was lost finds this true, and
/// is no conflict.
fn holds(stored: &Held, change: &PrintChange, name: Option<&str>) -> AppResult<bool> {
    Ok(name.is_none_or(|n| n == stored.name)
        && match &change.sheet {
            Some(sent) => *sent == parse::<Sheet>(&stored.sheet)?,
            None => true,
        }
        && match &change.slots {
            Some(sent) => *sent == parse::<Vec<Option<Slot>>>(&stored.slots)?,
            None => true,
        }
        && change.preset_id.is_none_or(|p| stored.preset_id == Some(p)))
}

/// Changes a print's name, layout or slots; what is not sent stays. A change of the cards, the art
/// or the layout carries the `updated_at` the page loaded the print with: when the stored print is
/// newer and holds something else, the change is refused and nothing is written, so another
/// device's work is not written over; one the stored print already holds is no conflict. The name
/// and the queue do not carry the moment.
#[utoipa::path(patch, path = "/api/prints/{id}", params(("id" = i64, Path)), request_body = PrintChange, responses((status = OK, body = Print)))]
pub async fn update(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(change): Json<PrintChange>,
) -> AppResult<Json<Print>> {
    let name = change
        .name
        .as_deref()
        .map(|n| checked_name(n, NAME_MAX))
        .transpose()?;
    if let Some(sheet) = &change.sheet {
        sheet.check()?;
    }
    received::own(&state, session.user_id, id).await?;
    if let Some(slots) = &change.slots {
        check_slots(slots)?;
        ensure_cards(&state, slots).await?;
    }
    let sheet = change.sheet.as_ref().map(json).transpose()?;
    let slots = change.slots.as_ref().map(json).transpose()?;
    // The check and the write are one transaction that takes the write lock at once, so two saves
    // at the same moment cannot both pass.
    let mut tx = crate::db::begin(&state.db).await?;
    let row = sqlx::query!(
        "SELECT updated_at, name, sheet, slots, preset_id FROM prints WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return Err(AppError::NotFound);
    };
    // The cards, the art and the layout carry the moment; the name does not.
    let guarded = change.sheet.is_some() || change.slots.is_some() || change.preset_id.is_some();
    let moved_on = change
        .updated_at
        .is_some_and(|given| row.updated_at > given);
    if guarded && moved_on {
        let held = Held {
            name: row.name,
            sheet: row.sheet,
            slots: row.slots,
            preset_id: row.preset_id,
        };
        if !holds(&held, &change, name.as_deref())? {
            return Err(AppError::PrintChanged);
        }
    }
    // Always past the moment before it: two saves within one second would share one, and a page that
    // knows only the first would overwrite the second unseen.
    let at = now().max(row.updated_at + 1);
    sqlx::query!(
        "UPDATE prints SET name = COALESCE(?, name), sheet = COALESCE(?, sheet),
             slots = COALESCE(?, slots), preset_id = COALESCE(?, preset_id), updated_at = ?
             WHERE id = ? AND user_id = ?",
        name,
        sheet,
        slots,
        change.preset_id,
        at,
        id,
        session.user_id
    )
    .execute(&mut *tx)
    .await?;
    if let Some(preset) = change.preset_id {
        // The mark of the preset goes in with the change, in the same transaction: a preset that
        // is not the user's leaves the change unwritten, as it always did.
        let marked = sqlx::query!(
            r#"UPDATE users SET last_preset_id = ?
               WHERE id = ? AND EXISTS (SELECT 1 FROM presets WHERE id = ? AND (locked = 1 OR user_id = ?))"#,
            preset,
            session.user_id,
            preset,
            session.user_id
        )
        .execute(&mut *tx)
        .await?;
        if marked.rows_affected() == 0 {
            return Err(AppError::NotFound);
        }
    }
    tx.commit().await?;
    Ok(Json(load(&state, session.user_id, id).await?))
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Removed {
    pub(crate) removed: bool,
}

#[utoipa::path(delete, path = "/api/prints/{id}", params(("id" = i64, Path)), responses((status = OK, body = Removed)))]
pub async fn remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Removed>> {
    let done = sqlx::query!(
        "DELETE FROM prints WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(Removed { removed: true }))
}

/// The copies of each printing a marked print holds: the greater of a double faced card's front
/// slots and its back slots, never their sum, for one card prints as one. Every slot counts: the
/// count needs no card data, so a card Scryfall holds no picture of counts too. Such a print
/// cannot be exported, but marking it still counts its copies.
pub(crate) fn counted_printing(slots: &[Option<Slot>]) -> BTreeMap<String, i64> {
    let mut fronts: BTreeMap<&str, i64> = BTreeMap::new();
    let mut backs: BTreeMap<&str, i64> = BTreeMap::new();
    for slot in slots.iter().flatten() {
        if slot.face == 1 {
            *backs.entry(slot.card.as_str()).or_default() += 1;
        } else {
            *fronts.entry(slot.card.as_str()).or_default() += 1;
        }
    }
    let mut counts: BTreeMap<String, i64> = BTreeMap::new();
    for (card, front) in fronts {
        let back = backs.get(card).copied().unwrap_or(0);
        counts.insert(card.to_owned(), front.max(back));
    }
    // A printing whose backs printed alone still counts them.
    for (card, back) in backs {
        counts.entry(card.to_owned()).or_insert(back);
    }
    counts
}

/// The answer to a mark: the mark's id, to take it back with, and the print it was made of.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Marked {
    mark: i64,
    print: Print,
}

/// Marks a print as printed: counts the copies it holds and records them, so every later print
/// of those cards shows the total. The mark and its cards go in one transaction.
#[utoipa::path(post, path = "/api/prints/{id}/printed", params(("id" = i64, Path)), responses((status = OK, body = Marked)))]
pub async fn mark_printed(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Marked>> {
    // A print another user owns, or that does not exist, answers 404 before anything is written.
    received::answered(&state, session.user_id, id).await?;
    let row = sqlx::query!(
        "SELECT slots FROM prints WHERE id = ? AND user_id = ?",
        id,
        session.user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let slots: Vec<Option<Slot>> = parse(&row.slots)?;
    let counted = counted_printing(&slots);
    if counted.is_empty() {
        return Err(AppError::bad("This print has no card with art"));
    }
    // The printings of one card count together: their copies go under one oracle id.
    let by_card = copies_by_card(&state, counted).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    let mark: i64 = sqlx::query_scalar!(
        r#"INSERT INTO print_marks (user_id, print_id, marked_at) VALUES (?, ?, ?)
           RETURNING id AS "id!""#,
        session.user_id,
        id,
        now()
    )
    .fetch_one(&mut *tx)
    .await?;
    for (card, copies) in by_card {
        sqlx::query!(
            "INSERT INTO print_mark_cards (mark_id, card, copies) VALUES (?, ?, ?)",
            mark,
            card,
            copies
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(Marked {
        mark,
        print: load(&state, session.user_id, id).await?,
    }))
}

/// Takes a mark back: the copies it counted no longer answer on the printings ahead. A mark of
/// another user's, or of another print, leaves the count where it was and answers 404.
#[utoipa::path(delete, path = "/api/prints/{id}/printed/{mark}", params(("id" = i64, Path), ("mark" = i64, Path)), responses((status = OK, body = Print)))]
pub async fn unmark_printed(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path((id, mark)): Path<(i64, i64)>,
) -> AppResult<Json<Print>> {
    let done = sqlx::query!(
        "DELETE FROM print_marks WHERE id = ? AND user_id = ? AND print_id = ?",
        mark,
        session.user_id,
        id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(load(&state, session.user_id, id).await?))
}

/// One queued print, as the Decks page's print queue shows it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct QueuePrint {
    id: i64,
    name: String,
    deck_id: Option<i64>,
    queued_at: i64,
    /// The username of who sent it, for a print sent to the user.
    from: Option<String>,
}

/// The user's print queue: the queued prints, oldest added first.
#[utoipa::path(get, path = "/api/print-queue", responses((status = OK, body = [QueuePrint])))]
pub async fn queue_list(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<QueuePrint>>> {
    let rows = sqlx::query_as!(
        QueuePrint,
        r#"SELECT id AS "id!", name, deck_id, queued_at AS "queued_at!: i64",
                  (SELECT username FROM users WHERE id = prints.sent_by) AS "from?: String"
           FROM prints WHERE user_id = ? AND queued_at IS NOT NULL ORDER BY queued_at, id"#,
        session.user_id
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Adds a print to the user's queue. Adding one already queued keeps its place; the print's
/// newest-change order is not touched. Refused while a card has no art to print: Scryfall has no
/// picture of it and it holds no MPC art.
#[utoipa::path(post, path = "/api/print-queue/{id}", params(("id" = i64, Path)), responses((status = OK, body = QueuePrint)))]
pub async fn queue_add(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<QueuePrint>> {
    // Only the print's own user; another user's id, or none, answers 404.
    received::answered(&state, session.user_id, id).await?;
    let print = load(&state, session.user_id, id).await?;
    export::printable(&state, &print.slots).await?;
    let done = sqlx::query!(
        "UPDATE prints SET queued_at = COALESCE(queued_at, ?) WHERE id = ? AND user_id = ?",
        now_ms(),
        id,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    let row = sqlx::query_as!(
        QueuePrint,
        r#"SELECT id AS "id!", name, deck_id, queued_at AS "queued_at!: i64",
                  (SELECT username FROM users WHERE id = prints.sent_by) AS "from?: String"
           FROM prints WHERE id = ? AND user_id = ?"#,
        id,
        session.user_id
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(row))
}

/// Takes a print out of the user's queue.
#[utoipa::path(delete, path = "/api/print-queue/{id}", params(("id" = i64, Path)), responses((status = OK, body = Removed)))]
pub async fn queue_remove(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Removed>> {
    let done = sqlx::query!(
        "UPDATE prints SET queued_at = NULL WHERE id = ? AND user_id = ? AND queued_at IS NOT NULL",
        id,
        session.user_id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(Removed { removed: true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_are_checked() {
        let ok = Slot {
            card: "c47d09a5-a6d2-4bc2-bf65-b32e3c897c49".into(),
            face: 0,
            art: None,
            by_hand: false,
            not_found: false,
        };
        assert!(check_slots(&[Some(ok.clone()), None]).is_ok());
        let bad_face = Slot {
            face: 2,
            ..ok.clone()
        };
        assert!(check_slots(&[Some(bad_face)]).is_err());
        let bad_id = Slot {
            card: "../x".into(),
            ..ok
        };
        assert!(check_slots(&[Some(bad_id)]).is_err());
    }

    #[test]
    fn a_slot_of_the_old_shape_is_accepted_and_gains_the_new_flags() {
        // A slot saved before the fields existed still loads, without them.
        let plain: Slot = serde_json::from_str(r#"{"card":"x","face":0,"art":null}"#).unwrap();
        assert!(!plain.by_hand && !plain.not_found);
        // An app offline during the update still sends the old fields; they are accepted and
        // dropped, the origin with them.
        let old: Slot = serde_json::from_str(
            r#"{"card":"x","face":0,"art":null,"from_scryfall":true,"origin":7}"#,
        )
        .unwrap();
        assert!(!old.by_hand && !old.not_found);
        // The new flags are written back; a field the slot no longer holds stays out.
        assert_eq!(
            serde_json::to_string(&old).unwrap(),
            r#"{"card":"x","face":0,"art":null,"by_hand":false,"not_found":false}"#
        );
    }

    #[test]
    fn rows_go_in_by_board_or_by_ids() {
        let boards = [Board::Main];
        // No ids given: the board decides.
        assert!(goes_in(1, "main", &boards, None));
        assert!(!goes_in(2, "side", &boards, None));
        assert!(!goes_in(3, "nonsense", &boards, None));
        // Ids given: only the listed ones, whatever board they are on.
        let ids = [7, 2];
        assert!(goes_in(2, "side", &boards, Some(&ids)));
        assert!(goes_in(7, "commander", &boards, Some(&ids)));
        assert!(!goes_in(1, "main", &boards, Some(&ids)));
    }

    #[test]
    fn names_are_trimmed_and_short() {
        assert_eq!(
            checked_name("  My Partial  ", NAME_MAX).unwrap(),
            "My Partial"
        );
        assert!(checked_name("   ", NAME_MAX).is_err());
        assert!(checked_name(&"x".repeat(NAME_MAX), NAME_MAX).is_ok());
        assert!(checked_name(&"x".repeat(NAME_MAX + 1), NAME_MAX).is_err());
    }

    #[test]
    fn sheets_round_up() {
        let s = Sheet::default();
        assert_eq!((sheets(100, &s), sheets(101, &s), sheets(0, &s)), (5, 6, 0));
    }

    fn counted_slot(card: &str, face: u8, art: Option<MpcArt>) -> Slot {
        Slot {
            card: card.into(),
            face,
            art,
            by_hand: false,
            not_found: false,
        }
    }

    fn mpc_art() -> MpcArt {
        MpcArt {
            id: "scan".into(),
            name: "A Scan".into(),
            dpi: 600,
            source: "MPC Autofill".into(),
        }
    }

    #[test]
    fn counted_printing_counts_each_single_faced_copy() {
        let art = mpc_art();
        let slots = vec![
            Some(counted_slot("sol", 0, Some(art.clone()))),
            Some(counted_slot("sol", 0, Some(art))),
        ];
        assert_eq!(
            counted_printing(&slots),
            BTreeMap::from([("sol".to_owned(), 2)])
        );
    }

    #[test]
    fn counted_printing_counts_a_double_faced_card_once_per_pair() {
        let art = mpc_art();
        // One copy's front and back slots are one card, never two.
        let one = vec![
            Some(counted_slot("delver", 0, Some(art.clone()))),
            Some(counted_slot("delver", 1, Some(art.clone()))),
        ];
        assert_eq!(
            counted_printing(&one),
            BTreeMap::from([("delver".to_owned(), 1)])
        );
        // Two copies' slots are two, the greater of the two faces' counts.
        let two = [
            one,
            vec![
                Some(counted_slot("delver", 0, Some(art.clone()))),
                Some(counted_slot("delver", 1, Some(art))),
            ],
        ]
        .concat();
        assert_eq!(
            counted_printing(&two),
            BTreeMap::from([("delver".to_owned(), 2)])
        );
    }

    #[test]
    fn counted_printing_counts_backs_alone() {
        let slots = vec![None, Some(counted_slot("delver", 1, Some(mpc_art())))];
        assert_eq!(
            counted_printing(&slots),
            BTreeMap::from([("delver".to_owned(), 1)])
        );
    }

    #[test]
    fn counted_printing_counts_every_slot() {
        // Empty slots never count; every slot holding a card counts, whether it has art or not:
        // a card Scryfall holds no picture of counts too, and such a print cannot be exported.
        let empty = vec![None, None];
        assert!(counted_printing(&empty).is_empty());
        let plain = vec![Some(counted_slot("sol", 0, None))];
        assert_eq!(
            counted_printing(&plain),
            BTreeMap::from([("sol".to_owned(), 1)])
        );
    }
}
