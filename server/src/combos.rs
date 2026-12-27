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
use crate::decklist::Board;
use crate::decks;
use crate::error::AppResult;
use crate::outside::{Freshness, Outside, Request, Source};
use crate::scryfall::{self, CardView};

const API: &str = "https://backend.commanderspellbook.com/find-my-combos";
/// Combos move slowly, so a day of answers is enough.
const ONE_DAY: Duration = Duration::from_hours(24);
/// The most pages asked for after the first one: long answers come in pages, and ten more are
/// room enough for any deck.
const MAX_NEXT_PAGES: usize = 10;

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
    /// True when the answer holds more combos than the two lists show: a page still named a
    /// next one that was not asked for.
    more: bool,
}

/// The combos in a deck, read from Commander Spellbook, its pages joined. `commanders` go on
/// their own list; `main` holds main-board names only, never the maybeboard. A failure of the
/// first page is a clear `AppError`, never a panic, and logs the url and the error; a page after
/// the first that cannot be read is logged and the pages already read stand.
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
    let pages = combo_pages(&state.outside, &body).await?;
    let mut combos = parse(&pages, &in_deck);
    combos.cards = combo_cards(&state, &combos, &deck.cards).await;
    Ok(Json(combos))
}

/// The combos answer and the pages after it: the first ask, then the pages it names, up to ten,
/// each asked with POST and the same body as the first, joined in order. An address that is not
/// Commander Spellbook's own over https is not followed. Only a failure of the first page is an
/// error; a page after the first that cannot be read leaves the pages already read, and `more`
/// says the lists are not all of it.
async fn combo_pages(outside: &Outside, body: &Value) -> AppResult<Vec<Value>> {
    let first = outside
        .json(
            Request::post(Source::CommanderSpellbook, API, body.clone(), ONE_DAY),
            Freshness::Page,
        )
        .await
        .inspect_err(|e| tracing::warn!("Commander Spellbook {API}: {e}"))?;
    let mut pages = vec![first];
    for _ in 0..MAX_NEXT_PAGES {
        let Some(url) = pages.last().and_then(next_url).map(str::to_owned) else {
            break;
        };
        if !followable(&url) {
            break;
        }
        let page = match outside
            .json(
                Request::post(
                    Source::CommanderSpellbook,
                    url.clone(),
                    body.clone(),
                    ONE_DAY,
                ),
                Freshness::Page,
            )
            .await
        {
            Ok(page) => page,
            Err(e) => {
                // A page after the first that cannot be read leaves the pages already read: the
                // lists stand, and `more` says they are not all of it.
                tracing::warn!("Commander Spellbook {url}: {e}");
                break;
            }
        };
        pages.push(page);
    }
    Ok(pages)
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
        // The card the batch answers with is the card shown, however the printing it picks: the
        // window shows a picture and text only, so no nicer printing is asked for.
        if let Ok(found) = scryfall::by_names(&state.outside, &needing).await {
            cards.extend(found.iter().map(scryfall::view));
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

/// The address of the next page, when the answer names one.
fn next_url(answer: &Value) -> Option<&str> {
    answer
        .get("next")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Whether a next page's address may be followed: https, on backend.commanderspellbook.com and
/// no other, whatever the answer says.
fn followable(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https" && url.host_str() == Some("backend.commanderspellbook.com")
    })
}

/// Every page's `results.included` and `results.almostIncluded` into our lists, joined in page
/// order; every other list is ignored. `more` says the last page still named a next one.
fn parse(pages: &[Value], in_deck: &HashSet<String>) -> Combos {
    let mut included = Vec::new();
    let mut almost = Vec::new();
    for page in pages {
        let results = page.get("results").cloned().unwrap_or(Value::Null);
        included.extend(
            list(&results, "included")
                .iter()
                .map(|c| combo(c, in_deck, false)),
        );
        almost.extend(
            list(&results, "almostIncluded")
                .iter()
                .map(|c| combo(c, in_deck, true)),
        );
    }
    let more = pages.last().is_some_and(|last| next_url(last).is_some());
    Combos {
        included,
        almost,
        cards: Vec::new(),
        more,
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
        let combos = parse(&[data()], &deck);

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
        let combos = parse(&[data()], &deck);
        assert_eq!(combos.almost[0].id, "c2");
        assert_eq!(combos.almost[0].missing, Some("Dark Ritual".to_owned()));
    }

    #[test]
    fn combo_card_names_are_distinct_in_first_seen_order() {
        let combos = parse(&[data()], &in_deck(&["Sol Ring", "Mox Jet"]));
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
        let combos = parse(&[json!({})], &in_deck(&[]));
        assert_eq!(combos.included, Vec::<Combo>::new());
        assert_eq!(combos.almost, Vec::<Combo>::new());
        let only_other = parse(
            &[json!({ "results": { "couldBeIncluded": [ { "id": "z" } ] } })],
            &in_deck(&[]),
        );
        assert_eq!(only_other.included, Vec::<Combo>::new());
        assert_eq!(only_other.almost, Vec::<Combo>::new());
    }

    /// The pages of one answer, joined in page order; a page still naming a next one says so.
    #[test]
    fn the_pages_are_joined_and_a_next_one_left_says_more() {
        let deck = in_deck(&["Sol Ring"]);
        let first = json!({
            "results": { "included": [ { "id": "c1", "uses": [ { "card": { "name": "Sol Ring" } } ] } ] },
            "next": "https://backend.commanderspellbook.com/find-my-combos?offset=100",
        });
        let second = json!({
            "results": { "almostIncluded": [ { "id": "c2", "uses": [ { "card": { "name": "Dark Ritual" } } ] } ] },
        });
        let combos = parse(&[first, second], &deck);
        assert_eq!(combos.included.len(), 1);
        assert_eq!(combos.included[0].id, "c1");
        assert_eq!(combos.almost.len(), 1);
        assert_eq!(combos.almost[0].id, "c2");
        // The last page names no next: the lists are all of it.
        assert!(!combos.more);
        // A last page that still names a next one: there are more combos than the lists show.
        let more = parse(
            &[json!({ "results": {}, "next": "https://backend.commanderspellbook.com/x" })],
            &deck,
        );
        assert!(more.more);
        let none = parse(&[json!({ "results": {} })], &deck);
        assert!(!none.more);
    }

    /// The next page's address is followed only on Commander Spellbook over https.
    #[test]
    fn a_next_address_is_read_and_followed_only_on_commander_spellbook() {
        assert_eq!(
            next_url(
                &json!({ "next": " https://backend.commanderspellbook.com/find-my-combos?offset=1 " })
            ),
            Some("https://backend.commanderspellbook.com/find-my-combos?offset=1")
        );
        assert_eq!(next_url(&json!({ "next": "   " })), None);
        assert_eq!(next_url(&json!({ "next": null })), None);
        assert_eq!(next_url(&json!({})), None);
        assert!(followable(
            "https://backend.commanderspellbook.com/find-my-combos?offset=1"
        ));
        assert!(!followable("http://backend.commanderspellbook.com/x"));
        assert!(!followable(
            "https://backend.commanderspellbook.com.evil.example/x"
        ));
        assert!(!followable("https://evil.example/x"));
        assert!(!followable("not a url"));
    }

    /// A store with nothing kept, and the outside that reads it, for the tests that stand an
    /// answer in it.
    async fn store() -> (tempfile::TempDir, sqlx::SqlitePool, Outside) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path()).await.unwrap();
        let outside = Outside::new(db.clone()).unwrap();
        (dir, db, outside)
    }

    /// Stands a Commander Spellbook answer in the store for this address and body, under the key
    /// the ask goes out with. `answer` is stored as it comes: an answer that is no JSON makes the
    /// ask fail to read it.
    async fn seed_page(db: &sqlx::SqlitePool, url: &str, body: &Value, answer: &str) {
        let req = Request::post(Source::CommanderSpellbook, url, body.clone(), ONE_DAY);
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('commander-spellbook', ?, ?, 1, ?)",
        )
        .bind(req.cache_key())
        .bind(answer)
        .bind(crate::time::now() + 3600)
        .execute(db)
        .await
        .unwrap();
    }

    /// The two pages asked with the same body, joined: the next address is asked with POST and
    /// the deck, as the first ask is.
    #[tokio::test]
    async fn the_two_pages_are_asked_with_the_same_body_and_joined() {
        let (_dir, db, outside) = store().await;
        let body = json!({ "commanders": [ { "card": "Sol Ring" } ], "main": [] });
        let next = "https://backend.commanderspellbook.com/find-my-combos?offset=100";
        seed_page(
            &db,
            API,
            &body,
            &json!({
                "results": { "included": [ { "id": "c1", "uses": [ { "card": { "name": "Sol Ring" } } ] } ] },
                "next": next,
            })
            .to_string(),
        )
        .await;
        seed_page(
            &db,
            next,
            &body,
            &json!({
                "results": { "almostIncluded": [ { "id": "c2", "uses": [ { "card": { "name": "Dark Ritual" } } ] } ] },
            })
            .to_string(),
        )
        .await;
        let pages = combo_pages(&outside, &body).await.unwrap();
        assert_eq!(pages.len(), 2);
        let combos = parse(&pages, &in_deck(&["Sol Ring"]));
        assert_eq!(combos.included.len(), 1);
        assert_eq!(combos.included[0].id, "c1");
        assert_eq!(combos.almost.len(), 1);
        assert_eq!(combos.almost[0].id, "c2");
        // The last page names no next: the lists are all of it.
        assert!(!combos.more);
    }

    /// A page after the first that cannot be read leaves the pages already read and says `more`;
    /// only a failure of the first page is an error.
    #[tokio::test]
    async fn a_page_that_cannot_be_read_leaves_the_pages_read_and_says_more() {
        let (_dir, db, outside) = store().await;
        let body = json!({ "commanders": [], "main": [] });
        let next = "https://backend.commanderspellbook.com/find-my-combos?offset=100";
        seed_page(
            &db,
            API,
            &body,
            &json!({
                "results": { "included": [ { "id": "c1", "uses": [ { "card": { "name": "Sol Ring" } } ] } ] },
                "next": next,
            })
            .to_string(),
        )
        .await;
        // The next page stands in the store as no JSON: the ask cannot read it, and fails without
        // reaching the network.
        seed_page(&db, next, &body, "this is not json").await;
        let pages = combo_pages(&outside, &body).await.unwrap();
        assert_eq!(pages.len(), 1);
        let combos = parse(&pages, &in_deck(&[]));
        assert_eq!(combos.included.len(), 1);
        assert_eq!(combos.included[0].id, "c1");
        // The page that could not be read leaves `more` true: the lists are not all of it.
        assert!(combos.more);
    }
}
