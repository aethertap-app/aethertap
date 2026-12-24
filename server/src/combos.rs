//! Combos in a deck, from Commander Spellbook: the combos the deck already holds and the ones
//! one card short, read when the owner opens the Combos section. Nothing is kept beyond
//! Commander Spellbook's own day-long answer.

use std::collections::HashSet;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use serde::Serialize;
use serde_json::{Value, json};

use crate::AppState;
use crate::auth::Session;
use crate::decklist::{Board, Line};
use crate::decks;
use crate::error::AppResult;
use crate::outside::{Freshness, Request, Source};
use crate::scryfall::{self, CardView};

const API: &str = "https://backend.commanderspellbook.com/find-my-combos";
/// Combos move slowly, so a day of answers is enough.
const ONE_DAY: Duration = Duration::from_hours(24);

/// One combo, in the words the section shows.
#[derive(Debug, PartialEq, Serialize, utoipa::ToSchema)]
pub struct Combo {
    id: String,
    /// The card names the combo uses.
    cards: Vec<String>,
    /// The one card short of the combo, on a combo one card away only.
    missing: Option<String>,
    /// What the combo produces.
    produces: Vec<String>,
    /// The steps, line breaks kept.
    steps: String,
    /// Easy and notable prerequisites, one a line.
    prerequisites: String,
    /// Mana needed, Commander Spellbook's own notation.
    mana: String,
}

/// Combos in the deck and combos one card short.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Combos {
    included: Vec<Combo>,
    almost: Vec<Combo>,
    /// Every distinct card name used by any combo, as a card view; a name not found is left out.
    cards: Vec<CardView>,
}

/// The combos in a deck, read once from Commander Spellbook. `commanders` go on their own list;
/// `main` holds main-board names only, never the maybeboard. On any outside error a clear
/// `AppError`, never a panic; a failure logs the url and the error, nothing more.
#[utoipa::path(get, path = "/api/decks/{id}/combos", params(("id" = i64, Path)), responses((status = OK, body = Combos)))]
pub async fn deck_combos(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Combos>> {
    let deck = decks::load(&state, session.user_id, id).await?;
    // in_deck holds the same cards we send to Commander Spellbook, the commanders and the
    // mainboard only, lowercased; a maybeboard or token copy must not make a combo look included.
    let mut in_deck = HashSet::new();
    let mut commanders = Vec::new();
    let mut main = Vec::new();
    for c in &deck.cards {
        let name = c.card.name.clone();
        if name.is_empty() {
            continue;
        }
        match c.board {
            Board::Commander => {
                in_deck.insert(name.to_lowercase());
                commanders.push(name);
            }
            Board::Main => {
                in_deck.insert(name.to_lowercase());
                main.push(name);
            }
            Board::Side | Board::Maybe | Board::Tokens => {}
        }
    }
    let body = json!({
        "commanders": commanders.iter().map(|n| json!({ "card": n })).collect::<Vec<_>>(),
        "main": main.iter().map(|n| json!({ "card": n })).collect::<Vec<_>>(),
    });
    let data = state
        .outside
        .json(
            Request::post(Source::CommanderSpellbook, API, body, ONE_DAY),
            Freshness::Page,
        )
        .await
        .inspect_err(|e| tracing::warn!("Commander Spellbook {API}: {e}"))?;
    let mut combos = parse(&data, &in_deck);
    combos.cards = combo_cards(&state, &combos, &deck.cards).await;
    Ok(Json(combos))
}

/// Every distinct card name used by any combo, as a card view. Cards already in the deck come from
/// the deck; the rest are looked up on Scryfall. A name not found is left out; a failed lookup
/// gives no cards but the combos still return.
async fn combo_cards(
    state: &AppState,
    combos: &Combos,
    deck_cards: &[crate::decks::DeckCard],
) -> Vec<CardView> {
    let names = combo_card_names(combos);
    let mut in_deck_by_name: std::collections::HashMap<String, CardView> =
        std::collections::HashMap::new();
    for c in deck_cards {
        in_deck_by_name
            .entry(c.card.name.to_lowercase())
            .or_insert_with(|| c.card.clone());
    }
    let have: HashSet<String> = in_deck_by_name.keys().cloned().collect();
    let needing = names_needing_lookup(&names, &have);

    let mut cards = Vec::new();
    let mut seen = HashSet::new();
    for name in &names {
        let key = name.to_lowercase();
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(card) = in_deck_by_name.get(&key) {
            cards.push(card.clone());
        }
    }
    if !needing.is_empty() {
        let lines: Vec<Line> = needing
            .iter()
            .map(|name| Line::named(name, Board::Main))
            .collect();
        if let Ok(found) = scryfall::resolve(&state.outside, &lines).await {
            cards.extend(
                found
                    .into_iter()
                    .filter_map(Result::ok)
                    .map(|c| scryfall::view(&c)),
            );
        }
    }
    cards
}

/// Distinct card names used by any combo, in first-seen order, case-insensitively distinct.
fn combo_card_names(combos: &Combos) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut names = Vec::new();
    for combo in combos.included.iter().chain(&combos.almost) {
        for name in &combo.cards {
            if name.is_empty() {
                continue;
            }
            if seen.insert(name.to_lowercase()) {
                names.push(name.clone());
            }
        }
    }
    names
}

/// Combo names not already known, in order; `have` holds lowercase names.
fn names_needing_lookup(names: &[String], have: &HashSet<String>) -> Vec<String> {
    names
        .iter()
        .filter(|n| !have.contains(&n.to_lowercase()))
        .cloned()
        .collect()
}

/// The empty list, for a field that is missing or not a list.
const NO: &[Value] = &[];

/// A list field, tolerant of a missing or malformed value.
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key)
        .and_then(Value::as_array)
        .map_or(NO, Vec::as_slice)
}

/// A text field, tolerant of a missing or malformed value.
fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// A combo's entries into our shape; nothing a combo lacks is an error.
fn combo(v: &Value, in_deck: &HashSet<String>, almost: bool) -> Combo {
    let cards: Vec<String> = list(v, "uses")
        .iter()
        .filter_map(|u| {
            u.get("card")
                .and_then(|c| c.get("name"))
                .and_then(Value::as_str)
        })
        .map(str::to_owned)
        .collect();
    let missing = if almost {
        // in_deck holds lowercase names; the combo's names match it case-insensitively.
        cards
            .iter()
            .find(|n| !in_deck.contains(&n.to_lowercase()))
            .cloned()
    } else {
        None
    };
    let produces = list(v, "produces")
        .iter()
        .filter_map(|p| {
            p.get("feature")
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
        })
        .map(str::to_owned)
        .collect();
    let notable = text(v, "notablePrerequisites");
    let easy = text(v, "easyPrerequisites");
    let prerequisites = [notable, easy]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Combo {
        id: text(v, "id"),
        cards,
        missing,
        produces,
        steps: text(v, "description"),
        prerequisites,
        mana: text(v, "manaNeeded"),
    }
}

/// `results.included` and `results.almostIncluded` into our lists; every other list is ignored.
fn parse(data: &Value, in_deck: &HashSet<String>) -> Combos {
    let results = data.get("results").cloned().unwrap_or(Value::Null);
    let read = |key: &str, almost: bool| -> Vec<Combo> {
        list(&results, key)
            .iter()
            .map(|c| combo(c, in_deck, almost))
            .collect()
    };
    Combos {
        included: read("included", false),
        almost: read("almostIncluded", true),
        cards: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The deck's commander and mainboard names, lowercased, as `deck_combos` builds `in_deck`.
    fn in_deck(names: &[&str]) -> HashSet<String> {
        names.iter().map(|n| n.to_lowercase()).collect()
    }

    /// The shape Commander Spellbook answers; every field a combo may leave out is left out in
    /// the second combo.
    fn data() -> Value {
        json!({ "results": {
            "included": [ {
                "id": "c1",
                "uses": [
                    { "card": { "name": "Sol Ring", "imageUriFrontNormal": "https://x/sr.png" }, "quantity": 1 },
                    { "card": { "name": "Mox Jet", "imageUriFrontNormal": null }, "quantity": 1 },
                ],
                "produces": [ { "feature": { "name": "Infinite mana" } }, { "feature": { "name": "Win the game" } } ],
                "description": "Tap Sol Ring.\nBreak Mox Jet.\nWin.",
                "notes": "Any order.",
                "easyPrerequisites": "You have priority.",
                "notablePrerequisites": "Sol Ring is not countered.",
                "manaNeeded": "{1}",
                "bracketTag": "B", "popularity": 9000, "identity": "U",
            } ],
            "almostIncluded": [
                {
                    "id": "c2",
                    "uses": [
                        { "card": { "name": "Mox Jet" }, "quantity": 1 },
                        { "card": { "name": "Dark Ritual" }, "quantity": 1 },
                    ],
                    "produces": [ { "feature": { "name": "Infinite mana" } } ],
                    "description": "Add {B}.\nPass.",
                    "notes": null,
                    "easyPrerequisites": "",
                    "notablePrerequisites": "",
                    "manaNeeded": "{B}",
                    "bracketTag": null, "popularity": null, "identity": null,
                },
                { "id": "c3" },
            ],
            "almostIncludedByAddingColors": [ { "id": "x" } ],
            "almostIncludedByChangingCommanders": [ { "id": "y" } ],
            "couldBeIncluded": [ { "id": "z" } ],
        } })
    }

    #[test]
    fn a_sample_response_becomes_the_two_lists() {
        let deck = in_deck(&["Sol Ring", "Mox Jet"]);
        let combos = parse(&data(), &deck);

        assert_eq!(combos.included.len(), 1);
        let inc = &combos.included[0];
        assert_eq!(inc.id, "c1");
        assert_eq!(inc.cards, vec!["Sol Ring".to_owned(), "Mox Jet".to_owned()]);
        assert_eq!(inc.missing, None);
        assert_eq!(
            inc.produces,
            vec!["Infinite mana".to_owned(), "Win the game".to_owned()]
        );
        assert_eq!(inc.steps, "Tap Sol Ring.\nBreak Mox Jet.\nWin.");
        assert_eq!(
            inc.prerequisites,
            "Sol Ring is not countered.\nYou have priority."
        );
        assert_eq!(inc.mana, "{1}");

        assert_eq!(combos.almost.len(), 2);
        let almost = &combos.almost[0];
        assert_eq!(almost.id, "c2");
        assert_eq!(almost.missing, Some("Dark Ritual".to_owned()));
        assert_eq!(almost.produces, vec!["Infinite mana".to_owned()]);
        assert_eq!(almost.steps, "Add {B}.\nPass.");
        assert_eq!(almost.prerequisites, "");
        assert_eq!(almost.mana, "{B}");

        // A combo missing fields is kept, empty, never an error.
        let bare = &combos.almost[1];
        assert_eq!(bare.id, "c3");
        assert_eq!(bare.cards, Vec::<String>::new());
        assert_eq!(bare.missing, None);
        assert_eq!(bare.produces, Vec::<String>::new());
        assert_eq!(bare.steps, "");
        assert_eq!(bare.prerequisites, "");
        assert_eq!(bare.mana, "");
    }

    /// The maybeboard is not part of `in_deck`, so an almost combo whose missing card sits there
    /// still gets it; "MOX JET" in the deck matches the combo's "Mox Jet" ignoring case, so the
    /// missing card is Dark Ritual, the one in neither commanders nor main.
    #[test]
    fn a_missing_card_is_reported_and_matched_case_insensitively() {
        let deck = in_deck(&["MOX JET"]);
        let combos = parse(&data(), &deck);
        assert_eq!(combos.almost[0].id, "c2");
        assert_eq!(combos.almost[0].missing, Some("Dark Ritual".to_owned()));
    }

    #[test]
    fn combo_card_names_are_distinct_in_first_seen_order() {
        let combos = parse(&data(), &in_deck(&["Sol Ring", "Mox Jet"]));
        assert_eq!(
            combo_card_names(&combos),
            vec![
                "Sol Ring".to_owned(),
                "Mox Jet".to_owned(),
                "Dark Ritual".to_owned()
            ]
        );
    }

    #[test]
    fn names_needing_lookup_skips_what_is_already_known() {
        let names = vec![
            "Sol Ring".to_owned(),
            "Mox Jet".to_owned(),
            "Dark Ritual".to_owned(),
        ];
        let have = in_deck(&["sol ring", "mox jet"]);
        let have_lower: HashSet<String> = have.iter().map(|n| n.to_lowercase()).collect();
        assert_eq!(
            names_needing_lookup(&names, &have_lower),
            vec!["Dark Ritual".to_owned()]
        );
        assert_eq!(
            names_needing_lookup(&names, &names.iter().map(|n| n.to_lowercase()).collect()),
            Vec::<String>::new()
        );
    }

    #[test]
    fn other_lists_are_ignored_and_a_bare_response_is_empty() {
        let combos = parse(&json!({}), &in_deck(&[]));
        assert_eq!(combos.included, Vec::<Combo>::new());
        assert_eq!(combos.almost, Vec::<Combo>::new());
        let only_other = parse(
            &json!({ "results": { "couldBeIncluded": [ { "id": "z" } ] } }),
            &in_deck(&[]),
        );
        assert_eq!(only_other.included, Vec::<Combo>::new());
        assert_eq!(only_other.almost, Vec::<Combo>::new());
    }
}
