//! Preconstructed decks from MTGJSON: the list of every deck it carries, and the making of one
//! as a deck of the signed-in user, the way a share import makes one. The list is kept a day and
//! an older kept answer stands in when MTGJSON is away; a deck file is large, so it is kept only
//! an hour. Every card is read from its deck file by its Scryfall id, and any card MTGJSON cannot
//! place on Scryfall is kept as a miss of the deck, the way an import keeps an unmatched line.

use std::time::Duration;

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::decklist::{Board, Line};
use crate::error::{AppError, AppResult};
use crate::outside::{Freshness, Request, Source};
use crate::settings::{self, Setting};
use crate::time::now;
use crate::{decks, scryfall};

const API: &str = "https://mtgjson.com/api/v5";
/// The list of decks is asked of at most once a day.
const LIST_LIFETIME: Duration = Duration::from_hours(24);
/// A deck file is about 540 KB, much larger than any other answer, so it is kept only an hour;
/// the outside keep clears what has gone out of date more than ten days after that.
const DECK_LIFETIME: Duration = Duration::from_hours(1);

/// One deck of MTGJSON's list, as the list answers it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Precon {
    /// The deck file's name, which the making asks for.
    file: String,
    name: String,
    /// The code of the set the deck was printed in.
    code: String,
    /// The release date as MTGJSON writes it.
    released: String,
    /// The deck's type as MTGJSON writes it, such as "Commander Deck".
    kind: String,
}

/// Every preconstructed deck MTGJSON lists, newest release first and then by name. Kept a day;
/// when MTGJSON is away an older kept answer stands in.
#[utoipa::path(get, path = "/api/precons", responses((status = OK, body = [Precon])))]
pub async fn list(State(state): State<AppState>) -> AppResult<Json<Vec<Precon>>> {
    Ok(Json(deck_list(&state.outside).await?))
}

async fn deck_list(outside: &crate::outside::Outside) -> AppResult<Vec<Precon>> {
    let answer = outside
        .json(
            Request::get(
                Source::MtgJson,
                format!("{API}/DeckList.json"),
                LIST_LIFETIME,
            ),
            Freshness::Page,
        )
        .await?;
    let mut list: Vec<Precon> = answer
        .get("data")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |decks| decks.iter().map(entry).collect());
    list.sort_by(|a, b| {
        b.released
            .cmp(&a.released)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(list)
}

fn entry(v: &Value) -> Precon {
    let text = |key: &str| {
        v.get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    Precon {
        file: text("fileName"),
        name: text("name"),
        code: text("code"),
        released: text("releaseDate"),
        kind: text("type"),
    }
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PreconIn {
    /// A `fileName` of the list, one of MTGJSON's own.
    file: String,
}

/// One card of a board of a deck file.
struct Card {
    count: u32,
    name: String,
    set: String,
    number: String,
    id: Option<String>,
}

fn card(v: &Value) -> Card {
    let text = |key: &str| {
        v.get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let id = v
        .get("identifiers")
        .and_then(|ids| ids.get("scryfallId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    Card {
        count: v
            .get("count")
            .and_then(Value::as_u64)
            .and_then(|count| u32::try_from(count).ok())
            .unwrap_or(1),
        name: text("name"),
        set: text("setCode"),
        number: text("number"),
        id,
    }
}

/// The cards of one board of a deck file, empty when the board is missing or empty.
fn read_board(data: &Value, key: &str) -> Vec<Card> {
    data.get(key)
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |cards| cards.iter().map(card).collect())
}

/// The miss text of a card, written the way a pasted line is: `2 Sol Ring (TRC) 45`.
fn line_text(c: &Card) -> String {
    match (c.set.is_empty(), c.number.is_empty()) {
        (false, false) => format!("{} {} ({}) {}", c.count, c.name, c.set, c.number),
        (false, true) => format!("{} {} ({})", c.count, c.name, c.set),
        (true, _) => format!("{} {}", c.count, c.name),
    }
}

/// The reason a card is a miss, in the words the other misses use.
fn miss_reason(c: &Card) -> String {
    match (c.set.is_empty(), c.number.is_empty()) {
        (false, false) => format!("No printing {} {}", c.set.to_uppercase(), c.number),
        (false, true) => format!("No {} in {}", c.name, c.set.to_uppercase()),
        (true, _) => format!("No card named {}", c.name),
    }
}

/// The precon's name cut to the app's limit for deck names, so a long one is kept, not refused.
fn deck_name(name: &str) -> String {
    name.chars().take(decks::NAME_MAX).collect()
}

/// The three boards of a deck file, in the order their ids are asked for; displayCommander and
/// tokens are not boards of the deck.
fn boards_of(data: &Value) -> Vec<(Board, Vec<Card>)> {
    let mut boards: Vec<(Board, Vec<Card>)> = Vec::new();
    for (board, key) in [
        (Board::Commander, "commander"),
        (Board::Main, "mainBoard"),
        (Board::Side, "sideBoard"),
    ] {
        let cards = read_board(data, key);
        if !cards.is_empty() {
            boards.push((board, cards));
        }
    }
    boards
}

/// Every id once, in the order the boards hold them, so the same printing on two lines is
/// fetched once.
fn wanted_ids(boards: &[(Board, Vec<Card>)]) -> Vec<String> {
    let mut wanted: Vec<String> = Vec::new();
    for (_, cards) in boards {
        for c in cards {
            if let Some(id) = &c.id
                && !wanted.iter().any(|w| w == id)
            {
                wanted.push(id.clone());
            }
        }
    }
    wanted
}

/// One card placed on a board: its line, the board, and the Scryfall printing it joined.
type Placed<'a> = (Line, Board, &'a Value);

/// One line per card Scryfall answers, in the order the boards hold them, and the cards it did
/// not answer as misses: a card with no id, or whose id Scryfall does not know.
fn placed<'a>(
    boards: &'a [(Board, Vec<Card>)],
    by_id: &'a std::collections::HashMap<&'a str, &'a Value>,
) -> (Vec<Placed<'a>>, Vec<(String, String)>) {
    let mut lines: Vec<Placed<'a>> = Vec::new();
    let mut misses: Vec<(String, String)> = Vec::new();
    for (board, cards) in boards {
        for c in cards {
            let found = c.id.as_deref().and_then(|id| by_id.get(id).copied());
            let Some(found) = found else {
                misses.push((line_text(c), miss_reason(c)));
                continue;
            };
            lines.push((
                Line {
                    quantity: c.count,
                    name: c.name.clone(),
                    set: (!c.set.is_empty()).then(|| c.set.clone()),
                    number: (!c.number.is_empty()).then(|| c.number.clone()),
                    lang: None,
                    token: false,
                    category: None,
                    board: *board,
                    text: line_text(c),
                },
                *board,
                found,
            ));
        }
    }
    (lines, misses)
}

/// Makes a deck of the signed-in user from one of MTGJSON's preconstructed decks and answers it,
/// the way a share import makes one. The file is checked against the list before anything else is
/// fetched, so anything else answers not found without a further call and no caller can steer the
/// address. Everything outside is fetched before anything is written, so a failure makes no deck.
/// The tokens the cards make are added afterwards the way a pasted deck list adds them; a token
/// failure does not lose the deck.
#[utoipa::path(
    post,
    path = "/api/precons",
    request_body = PreconIn,
    responses((status = OK, body = decks::Deck))
)]
pub async fn create(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<PreconIn>,
) -> AppResult<Json<decks::Deck>> {
    let list = deck_list(&state.outside).await?;
    if !list.iter().any(|p| p.file == body.file) {
        return Err(AppError::NotFound);
    }
    let outside = &state.outside;
    let file = outside
        .json(
            Request::get(
                Source::MtgJson,
                format!("{API}/decks/{}.json", body.file),
                DECK_LIFETIME,
            ),
            Freshness::Fresh,
        )
        .await?;
    let Some(data) = file.get("data") else {
        return Err(AppError::Outside {
            service: Source::MtgJson.label(),
            status: 0,
            detail: "the deck file holds no data".to_owned(),
        });
    };
    let boards = boards_of(data);
    let found = scryfall::by_ids(outside, &wanted_ids(&boards)).await?;
    let by_id: std::collections::HashMap<&str, &Value> = found
        .iter()
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(|id| (id, c)))
        .collect();
    let (lines, misses) = placed(&boards, &by_id);
    let auto_tokens = settings::load(&state.db)
        .await?
        .get(Setting::AutoTokens.key())
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let mut matched = Vec::with_capacity(lines.len());
    let mut makers = Vec::new();
    for (line, board, card) in &lines {
        matched.push((line, *board, scryfall::keep(&state.db, card).await?));
        if auto_tokens {
            makers.push(Value::clone(card));
        }
    }
    // The deck's own name, cut to the app's limit; the format is commander when the commander
    // board holds a card, and nothing here carries an author, so the owner is the author.
    let name = decks::check_name(&deck_name(
        data.get("name").and_then(Value::as_str).unwrap_or_default(),
    ))?;
    let format = if matched
        .iter()
        .any(|(_, board, _)| *board == Board::Commander)
    {
        Some("commander")
    } else {
        None
    };
    let mut tx = crate::db::begin(&state.db).await?;
    let at = now();
    let id = sqlx::query_scalar!(
        r#"INSERT INTO decks (name, format, user_id, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id AS "id!""#,
        name,
        format,
        session.user_id,
        None::<&str>,
        at,
        at
    )
    .fetch_one(&mut *tx)
    .await?;
    decks::add_lines(&mut tx, id, matched, misses).await?;
    tx.commit().await?;
    // The cards are saved; failing to add tokens now must not fail the request, a retry would
    // double their quantities. The deck's Tokens button is the way to fetch them again.
    if let Err(e) = decks::add_tokens(&state, id, &makers).await {
        tracing::warn!("deck {id}: tokens after precon import: {e}");
    }
    Ok(Json(decks::load(&state, session.user_id, id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card_json(count: u32, name: &str, set: &str, number: &str, id: Option<&str>) -> Value {
        let mut v =
            serde_json::json!({"count": count, "name": name, "setCode": set, "number": number});
        if let Some(id) = id {
            v["identifiers"] = serde_json::json!({"scryfallId": id});
        }
        v
    }

    #[test]
    fn a_line_is_written_the_way_a_pasted_one_is() {
        let c = card(&card_json(2, "Sol Ring", "TRC", "45", Some("abc")));
        assert_eq!(line_text(&c), "2 Sol Ring (TRC) 45");
        let no_set = card(&card_json(1, "Sol Ring", "", "", None));
        assert_eq!(line_text(&no_set), "1 Sol Ring");
        let no_number = card(&card_json(1, "Sol Ring", "TRC", "", None));
        assert_eq!(line_text(&no_number), "1 Sol Ring (TRC)");
    }

    #[test]
    fn a_miss_carries_the_words_the_other_misses_use() {
        assert_eq!(
            miss_reason(&card(&card_json(2, "Sol Ring", "trc", "45", None))),
            "No printing TRC 45"
        );
        assert_eq!(
            miss_reason(&card(&card_json(1, "Sol Ring", "TRC", "", None))),
            "No Sol Ring in TRC"
        );
        assert_eq!(
            miss_reason(&card(&card_json(1, "Sol Ring", "", "", None))),
            "No card named Sol Ring"
        );
    }

    #[test]
    fn a_long_name_is_cut_to_the_app_s_limit() {
        let long = "x".repeat(decks::NAME_MAX + 50);
        assert_eq!(deck_name(&long).chars().count(), decks::NAME_MAX);
        assert_eq!(deck_name("Short"), "Short");
    }
}
