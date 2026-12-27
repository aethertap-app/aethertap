//! Card data from Scryfall: matching deck list lines to printings, keeping the card data, and the
//! shape the interface draws a card from.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};

use crate::decklist::Line;
use crate::error::{AppError, AppResult};
use crate::outside::{Freshness, Outside, Request, Source};
use crate::time::now;

pub(crate) const API: &str = "https://api.scryfall.com";
/// Scryfall's collection endpoint takes at most this many identifiers at once.
const COLLECTION_BATCH: usize = 75;
const CARD_LIFETIME: Duration = Duration::from_hours(7 * 24);
const SEARCH_LIFETIME: Duration = Duration::from_hours(24);
/// Set types whose printings are never picked by default for a plain name. `box` is Secret Lair,
/// `list` is The List's reprints slotted into Set Boosters.
const NOT_DEFAULT_SET_TYPES: &[&str] = &[
    "promo",
    "memorabilia",
    "funny",
    "alchemy",
    "token",
    "minigame",
    "treasure_chest",
    "box",
    "list",
];
/// Frames that make a printing special rather than regular.
const SPECIAL_FRAMES: &[&str] = &[
    "showcase",
    "extendedart",
    "inverted",
    "etched",
    "shatteredglass",
];

/// Letters and digits only, lower case: "Fire // Ice" and "fire/ice" read the same.
pub(crate) fn normalize(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn str_of<'a>(card: &'a Value, key: &str) -> &'a str {
    card.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Whether a card answers to a name: its full name, or the name of one of its faces.
fn named(card: &Value, name: &str) -> bool {
    let want = normalize(name);
    normalize(str_of(card, "name")) == want
        || card
            .get("card_faces")
            .and_then(Value::as_array)
            .is_some_and(|faces| faces.iter().any(|f| normalize(str_of(f, "name")) == want))
}

fn flag(card: &Value, key: &str) -> bool {
    card.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Paper, not a promo, not digital only.
fn printable(card: &Value) -> bool {
    let paper = card
        .get("games")
        .and_then(Value::as_array)
        .is_none_or(|g| g.iter().any(|x| x.as_str() == Some("paper")));
    paper && !flag(card, "digital") && !flag(card, "promo")
}

/// Whether a printing is fit to be the default for a plain name: printable, not from a novelty or
/// Secret Lair set, in a regular frame with a black or white border.
fn good_default(card: &Value) -> bool {
    let border = str_of(card, "border_color");
    let special_frame = card
        .get("frame_effects")
        .and_then(Value::as_array)
        .is_some_and(|f| {
            f.iter()
                .any(|e| SPECIAL_FRAMES.contains(&e.as_str().unwrap_or_default()))
        });
    let basic = str_of(card, "type_line").starts_with("Basic Land");
    printable(card)
        && !NOT_DEFAULT_SET_TYPES.contains(&str_of(card, "set_type"))
        && (border.is_empty() || border == "black" || border == "white")
        && !special_frame
        && (basic || !flag(card, "full_art"))
}

/// Set types of a card's main releases, preferred over Commander decks and other products.
const MAIN_SET_TYPES: &[&str] = &["expansion", "core", "masters", "draft_innovation"];
/// Sets excluded by code because their type says nothing: The List reprints call themselves
/// `masters`.
const NOT_DEFAULT_SETS: &[&str] = &["plst", "sld", "slc", "slz"];

/// The best default, newest first within each step: a regular printing from a main set that is
/// in boosters, then one from a main set (the booster flag lags behind for new sets), then any
/// regular printing, for cards printed only in Commander decks and the like.
fn best_default(printings: &[Value]) -> Option<&Value> {
    let regular = |c: &&Value| good_default(c) && !NOT_DEFAULT_SETS.contains(&str_of(c, "set"));
    let main = |c: &&Value| regular(c) && MAIN_SET_TYPES.contains(&str_of(c, "set_type"));
    printings
        .iter()
        .find(|c| main(c) && flag(c, "booster"))
        .or_else(|| printings.iter().find(main))
        .or_else(|| printings.iter().find(regular))
}

/// A token printing to default to: printable, not Secret Lair or another novelty.
fn good_token(card: &Value) -> bool {
    printable(card) && !["box", "memorabilia", "funny", "promo"].contains(&str_of(card, "set_type"))
}

/// The name the collection endpoint accepts: the front half of a split or double faced name.
fn lookup_name(name: &str) -> &str {
    name.split_once("//")
        .map_or(name, |(front, _)| front)
        .trim()
}

fn quoted(name: &str) -> String {
    format!("!\"{}\"", name.replace('"', ""))
}

/// One piece of a path, percent-encoded: a byte that does not stand as itself in a path piece
/// becomes `%XX`. The dot is left out of what stands as itself, so a walk of dots stays inside
/// its piece too.
fn piece(text: &str) -> String {
    const STANDS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_~";
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if STANDS.contains(&b) {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[usize::from(b >> 4)] as char);
            out.push(HEX[usize::from(b & 0x0F)] as char);
        }
    }
    out
}

/// The address of one printing: the set, number and language of a pasted line, each as one
/// encoded piece, so none of them can shape the address beyond its piece.
fn card_url(set: &str, number: &str, lang: &str) -> String {
    format!(
        "{API}/cards/{}/{}/{}",
        piece(set),
        piece(number),
        piece(lang)
    )
}

/// The outcome for one deck list line: the printing it matched, or why it did not.
pub type Resolved = Result<Value, String>;

/// How a line's printing is found. A pasted list goes by the name, and the set and the number are
/// tried only when nothing has that name; a share code carries no name, only the set and the
/// number, and goes by them.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum By {
    /// A pasted list: the name alone picks the card, the default picture.
    Name,
    /// A share code: the set and the number name the printing.
    Printing,
}

/// Why a line that found nothing is missed, in the words the misses use.
fn nothing_found(line: &Line) -> String {
    match (&line.set, &line.number) {
        (Some(set), Some(number)) => format!("No printing {} {number}", set.to_uppercase()),
        (Some(set), None) => format!("No {} in {}", line.name, set.to_uppercase()),
        _ => format!("No card named {}", line.name),
    }
}

pub async fn resolve(outside: &Outside, lines: &[Line], by: By) -> AppResult<Vec<Resolved>> {
    let by_printing = by == By::Printing;
    let mut out: Vec<Option<Resolved>> = vec![None; lines.len()];
    let mut by_collection = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        // A token with a number is asked for by its set and number in the batch, which name the
        // printing exactly; a token without one, and any line with a language, take the slow
        // path.
        if (line.token && line.number.is_none()) || line.lang.is_some() {
            out[i] = Some(resolve_one(outside, line).await?);
        } else {
            by_collection.push(i);
        }
    }
    // In a pasted list the name is tried first; the lines whose name found nothing and that carry
    // a set and a number are asked for by them in a second pass, once the whole list has been
    // asked by name.
    let identifiers: Vec<Value> = by_collection
        .iter()
        .map(|&i| {
            let l = &lines[i];
            // A share code's line, and a token line whose name is shared with other cards, are
            // asked for by the set and the number; a pasted line goes by its name.
            let exact = by_printing || l.token;
            match (&l.set, &l.number, exact) {
                (Some(set), Some(number), true) => {
                    json!({ "set": set, "collector_number": number })
                }
                (Some(set), None, true) => json!({ "name": lookup_name(&l.name), "set": set }),
                _ => json!({ "name": lookup_name(&l.name) }),
            }
        })
        .collect();
    // The batch answer for a list is kept a day, as searches are, so a card Scryfall has only
    // just added is asked for again the next day rather than kept "not found" for a week.
    let found = collection(outside, &identifiers, SEARCH_LIFETIME, false).await?;
    // The nicer printing is asked for once per name in this list, however many lines carry it.
    let mut defaults: HashMap<String, Option<Value>> = HashMap::new();
    let mut by_set_number: Vec<usize> = Vec::new();
    for &i in &by_collection {
        let l = &lines[i];
        let exact = by_printing || l.token;
        let at = found.iter().position(|c| match (&l.set, &l.number, exact) {
            (Some(set), Some(number), true) => {
                str_of(c, "set") == set
                    && str_of(c, "collector_number").eq_ignore_ascii_case(number)
            }
            (Some(set), None, true) => str_of(c, "set") == set && named(c, &l.name),
            _ => named(c, &l.name),
        });
        out[i] = Some(match at {
            // The answer is copied, never taken away: two lines with one name may use the one
            // answer, and a card Scryfall answers only once for both lines still answers both.
            Some(at) => {
                let card = found[at].clone();
                // A pasted list takes the default picture, however the line was written: when
                // the answer is not a regular booster printing, the best default is asked for.
                if !by_printing
                    && !l.token
                    && best_default(std::slice::from_ref(&card))
                        .is_none_or(|_| !flag(&card, "booster"))
                {
                    let key = normalize(&l.name);
                    let nicer = if let Some(nicer) = defaults.get(&key) {
                        nicer.clone()
                    } else {
                        let nicer = default_printing(outside, &l.name).await?;
                        defaults.insert(key, nicer.clone());
                        nicer
                    };
                    Ok(nicer.unwrap_or(card))
                } else {
                    Ok(card)
                }
            }
            // A share code's set and number found no printing.
            None if by_printing => Err(nothing_found(l)),
            // The collection misses names printed on Universes Beyond cards, such as
            // "Venom, King in Black" on MAR's Skithiryx; search finds them, and the printing
            // that carries the name pasted is the one meant.
            None if l.set.is_none() => {
                let results = search_all(outside, &quoted(&l.name), "prints").await?;
                let want = normalize(&l.name);
                results
                    .iter()
                    .find(|c| normalize(str_of(c, "flavor_name")) == want)
                    .or_else(|| best_default(&results))
                    .or_else(|| results.first())
                    .cloned()
                    .ok_or_else(|| format!("No card named {}", l.name))
            }
            // The name found nothing and a set and a number follow: asked for in the second
            // pass, so this line is left for it.
            None if l.number.is_some() => {
                by_set_number.push(i);
                continue;
            }
            None => Err(nothing_found(l)),
        });
    }
    // The second pass: the set and the number of the lines whose name found nothing.
    resolve_by_set_number(outside, lines, &mut out, &by_set_number).await?;
    Ok(out
        .into_iter()
        .map(|r| r.unwrap_or_else(|| Err("Not looked up".into())))
        .collect())
}

/// The second pass of a pasted list: the set and the number of the lines whose name found nothing
/// are asked for by them, and a printing that answers is the line's.
async fn resolve_by_set_number(
    outside: &Outside,
    lines: &[Line],
    out: &mut [Option<Resolved>],
    by_set_number: &[usize],
) -> AppResult<()> {
    let identifiers: Vec<Value> = by_set_number
        .iter()
        .map(|&i| {
            let l = &lines[i];
            json!({ "set": l.set, "collector_number": l.number })
        })
        .collect();
    let found = collection(outside, &identifiers, SEARCH_LIFETIME, false).await?;
    for &i in by_set_number {
        let l = &lines[i];
        let at = found.iter().position(|c| {
            let (Some(set), Some(number)) = (&l.set, &l.number) else {
                return false;
            };
            str_of(c, "set") == set && str_of(c, "collector_number").eq_ignore_ascii_case(number)
        });
        out[i] = Some(match at {
            // The answer is copied, never taken away: two lines asked for the one printing both
            // get it.
            Some(at) => Ok(found[at].clone()),
            None => Err(nothing_found(l)),
        });
    }
    Ok(())
}

/// The cards Scryfall answers for these identifiers, asked for at most `COLLECTION_BATCH` at a
/// time. `lifetime` is how long an answer is kept; `now` asks Scryfall whatever the store holds
/// rather than reading an answer it kept.
async fn collection(
    outside: &Outside,
    identifiers: &[Value],
    lifetime: Duration,
    now: bool,
) -> AppResult<Vec<Value>> {
    let mut out = Vec::new();
    for batch in identifiers.chunks(COLLECTION_BATCH) {
        let req = Request::post(
            Source::Scryfall,
            format!("{API}/cards/collection"),
            json!({ "identifiers": batch }),
            lifetime,
        );
        let answer = if now {
            outside.json_now(req).await?
        } else {
            outside.json(req, Freshness::Fresh).await?
        };
        if let Some(data) = answer.get("data").and_then(Value::as_array) {
            out.extend(data.iter().cloned());
        }
    }
    Ok(out)
}

/// Lines the collection endpoint cannot answer: tokens and a language.
async fn resolve_one(outside: &Outside, line: &Line) -> AppResult<Resolved> {
    if let (Some(set), Some(number), Some(lang)) = (&line.set, &line.number, &line.lang) {
        let url = card_url(set, number, lang);
        return Ok(
            match outside
                .json(
                    Request::get(Source::Scryfall, url, CARD_LIFETIME),
                    Freshness::Fresh,
                )
                .await
            {
                Ok(card) => Ok(card),
                Err(AppError::Outside { status: 404, .. }) => Err(format!(
                    "No {lang} printing {} {number}",
                    set.to_uppercase()
                )),
                Err(e) => return Err(e),
            },
        );
    }
    let mut terms = vec![quoted(&line.name)];
    if line.token {
        terms.push("t:token".to_owned());
    }
    if let Some(set) = &line.set {
        terms.push(format!("e:{set}"));
    }
    if let Some(lang) = &line.lang {
        terms.push(format!("lang:{lang}"));
    }
    let q = terms.join(" ");
    let results = search_all(outside, &q, "prints").await?;
    let best = if line.token {
        results.iter().find(|c| good_token(c))
    } else {
        best_default(&results)
    }
    .or_else(|| results.first());
    Ok(best.cloned().ok_or_else(|| {
        if line.token {
            format!("No token named {}", line.name)
        } else {
            format!(
                "No {} printing of {}",
                line.lang.as_deref().unwrap_or("such"),
                line.name
            )
        }
    }))
}

/// The newest regular paper printing of a card, from boosters when there is one.
async fn default_printing(outside: &Outside, name: &str) -> AppResult<Option<Value>> {
    let q = format!("{} game:paper -is:promo -is:digital", quoted(name));
    let results = search_all(outside, &q, "prints").await?;
    Ok(best_default(&results).cloned())
}

/// The first page of a search, newest first. An empty answer when nothing matches.
async fn search_all(outside: &Outside, q: &str, unique: &str) -> AppResult<Vec<Value>> {
    let url = reqwest::Url::parse_with_params(
        &format!("{API}/cards/search"),
        &[
            ("q", q),
            ("unique", unique),
            ("order", "released"),
            ("dir", "desc"),
            ("include_extras", "true"),
        ],
    )
    .map_err(|e| AppError::Internal(e.to_string()))?;
    match outside
        .json(
            Request::get(Source::Scryfall, url.as_str(), SEARCH_LIFETIME),
            Freshness::Fresh,
        )
        .await
    {
        Ok(v) => Ok(v
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()),
        Err(AppError::Outside { status: 404, .. }) => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct SearchQuery {
    /// Scryfall's own search syntax.
    q: String,
    #[serde(default)]
    page: Option<u32>,
    /// Every printing instead of one per card.
    #[serde(default)]
    prints: bool,
    /// Scryfall's sort orders, such as name, cmc, usd or released.
    #[serde(default)]
    order: Option<String>,
    /// asc or desc.
    #[serde(default)]
    dir: Option<String>,
}

/// The sort orders Scryfall takes.
const ORDERS: &[&str] = &[
    "name",
    "set",
    "released",
    "rarity",
    "color",
    "usd",
    "cmc",
    "power",
    "toughness",
    "edhrec",
    "artist",
    "spoiled",
];

#[derive(Serialize, utoipa::ToSchema)]
pub struct SearchPage {
    cards: Vec<CardView>,
    total: u64,
    has_more: bool,
}

/// One page of a Scryfall search, newest printing first when asking for every printing.
#[utoipa::path(get, path = "/api/cards/search", params(SearchQuery), responses((status = OK, body = SearchPage)))]
pub async fn search(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    axum::extract::Query(query): axum::extract::Query<SearchQuery>,
) -> AppResult<axum::Json<SearchPage>> {
    let q = query.q.trim();
    if q.is_empty() || q.chars().count() > 500 {
        return Err(AppError::bad("Search must be 1 to 500 characters"));
    }
    let page = query.page.unwrap_or(1).clamp(1, 100).to_string();
    let (unique, order) = if query.prints {
        ("prints", "released")
    } else {
        ("cards", "name")
    };
    let order = query
        .order
        .as_deref()
        .filter(|o| ORDERS.contains(o))
        .unwrap_or(order);
    let dir = match query.dir.as_deref() {
        Some("desc") => "desc",
        Some("asc") => "asc",
        _ => "auto",
    };
    let url = reqwest::Url::parse_with_params(
        &format!("{API}/cards/search"),
        &[
            ("q", q),
            ("unique", unique),
            ("order", order),
            ("dir", dir),
            ("page", page.as_str()),
        ],
    )
    .map_err(|e| AppError::Internal(e.to_string()))?;
    let answer = match state
        .outside
        .json(
            Request::get(Source::Scryfall, url.as_str(), SEARCH_LIFETIME),
            Freshness::Page,
        )
        .await
    {
        Err(AppError::Outside { status: 404, .. }) => Value::Null,
        // Scryfall explains a query it cannot read; pass its words on.
        Err(AppError::Outside {
            status: 400,
            detail,
            ..
        }) => return Err(AppError::bad(detail)),
        other => other?,
    };
    let cards = answer
        .get("data")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |a| a.iter().map(view).collect());
    Ok(axum::Json(SearchPage {
        cards,
        total: answer
            .get("total_cards")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        has_more: answer
            .get("has_more")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }))
}

/// Keeps a card's data for every deck that uses it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct SetChoice {
    code: String,
    name: String,
}

/// What the search filters choose from.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Choices {
    /// Newest first, as Scryfall lists them.
    sets: Vec<SetChoice>,
    /// Keyword abilities, keyword actions and ability words, sorted.
    keywords: Vec<String>,
}

/// The sets and keywords a search can filter by.
#[utoipa::path(get, path = "/api/cards/choices", responses((status = OK, body = Choices)))]
pub async fn choices(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
) -> AppResult<axum::Json<Choices>> {
    let get = |path: &str| {
        state.outside.json(
            Request::get(Source::Scryfall, format!("{API}{path}"), CARD_LIFETIME),
            Freshness::Page,
        )
    };
    let data = |v: &Value| {
        v.get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let sets = data(&get("/sets").await?)
        .iter()
        // Digital-only sets are never printed.
        .filter(|s| s.get("digital").and_then(Value::as_bool) != Some(true))
        .map(|s| SetChoice {
            code: str_of(s, "code").to_owned(),
            name: str_of(s, "name").to_owned(),
        })
        .collect();
    let mut keywords = Vec::new();
    for catalog in ["keyword-abilities", "keyword-actions", "ability-words"] {
        keywords.extend(
            data(&get(&format!("/catalog/{catalog}")).await?)
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned),
        );
    }
    keywords.sort_unstable();
    keywords.dedup();
    Ok(axum::Json(Choices { sets, keywords }))
}

/// The card's own id, as Scryfall writes it.
pub fn id_of(card: &Value) -> Option<&str> {
    card.get("id").and_then(Value::as_str)
}

/// The card's oracle id: its own, or the first face's when it has faces. None when it has none.
pub fn oracle_id(card: &Value) -> Option<&str> {
    card.get("oracle_id")
        .or_else(|| card.pointer("/card_faces/0/oracle_id"))
        .and_then(Value::as_str)
}

/// Keeps a card's data for every deck that uses it. The writes go through whatever executor is
/// given, the pool on its own or an open transaction, so an import can save its cards together
/// with the deck in one group of writes.
pub async fn keep<'c, E>(executor: E, card: &Value) -> AppResult<String>
where
    E: sqlx::Executor<'c, Database = sqlx::Sqlite>,
{
    let id = str_of(card, "id").to_owned();
    if id.is_empty() {
        return Err(AppError::Internal("card without an id".into()));
    }
    let oracle = oracle_id(card).map(str::to_owned);
    let name = str_of(card, "name").to_owned();
    let data = card.to_string();
    let at = now();
    sqlx::query!(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (scryfall_id) DO UPDATE SET oracle_id = excluded.oracle_id, name = excluded.name,
             data = excluded.data, fetched_at = excluded.fetched_at",
        id,
        oracle,
        name,
        data,
        at
    )
    .execute(executor)
    .await?;
    Ok(id)
}

/// What the interface needs to draw and count a card.
#[derive(Clone, Serialize, utoipa::ToSchema)]
pub struct CardView {
    pub(crate) id: String,
    oracle_id: Option<String>,
    pub name: String,
    mana_cost: String,
    cmc: f64,
    type_line: String,
    colors: Vec<String>,
    color_identity: Vec<String>,
    pub(crate) set: String,
    set_name: String,
    pub(crate) collector_number: String,
    rarity: String,
    pub(crate) lang: String,
    layout: String,
    /// Rules text, each face's under the last for a card with faces.
    pub(crate) oracle_text: String,
    /// The name printed on a Universes Beyond card in place of its own.
    flavor_name: Option<String>,
    /// The front face, through the app's image proxy.
    image: Option<String>,
    /// The back face of a double faced card.
    back_image: Option<String>,
    #[schema(value_type = Object)]
    legalities: Value,
    price_usd: Option<String>,
    /// The colours of mana the card can make, for a deck's mana sources.
    produced_mana: Vec<String>,
    /// On Commander's Game Changers list, which decides brackets.
    game_changer: bool,
    artist: String,
    /// The frame's year, such as 1997 or 2015, and its effects, such as showcase or extendedart.
    frame: String,
    frame_effects: Vec<String>,
    border_color: String,
    full_art: bool,
    /// Popularity on EDHREC as Scryfall reports it; 1 is the most played.
    edhrec_rank: Option<u64>,
    released_at: String,
    /// Every price Scryfall has, in US dollars, euros and MTGO tickets, plain and foil.
    #[schema(value_type = Object)]
    prices: Value,
    keywords: Vec<String>,
    power: Option<String>,
    toughness: Option<String>,
    loyalty: Option<String>,
    reserved: bool,
}

/// Scryfall's image address as an `/img/scryfall/...` address.
pub fn proxied(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://cards.scryfall.io/")?;
    Some(match rest.split_once('?') {
        Some((path, version)) => format!("/img/scryfall/{path}?v={version}"),
        None => format!("/img/scryfall/{rest}"),
    })
}

fn face_image(card: &Value, face: usize) -> Option<String> {
    let uris = if face == 0 {
        card.get("image_uris")
    } else {
        None
    }
    .or_else(|| card.pointer(&format!("/card_faces/{face}/image_uris")))?;
    proxied(uris.get("normal").and_then(Value::as_str)?)
}

/// The tokens and emblems a card makes, as Scryfall links them: each one's printing id and its
/// name. A token is a part whose component is token and whose type line starts with Token; an
/// emblem is a part whose type line starts with Emblem. The card itself, and every other part such
/// as a dungeon or a helper card, is left out.
pub fn made_parts(card: &Value) -> Vec<(String, String)> {
    card.get("all_parts")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |parts| {
            parts
                .iter()
                .filter(|p| {
                    (str_of(p, "component") == "token"
                        && str_of(p, "type_line").starts_with("Token"))
                        || str_of(p, "type_line").starts_with("Emblem")
                })
                .filter(|p| str_of(p, "id") != str_of(card, "id"))
                .map(|p| (str_of(p, "id").to_owned(), str_of(p, "name").to_owned()))
                .collect()
        })
}

/// Cards by their Scryfall ids, through the collection endpoint, 75 at a time. `now` asks
/// Scryfall whatever the store holds, for work that must see today's answers rather than one the
/// store kept for up to its lifetime; false goes through the store as every other ask does.
pub async fn by_ids(outside: &Outside, ids: &[String], now: bool) -> AppResult<Vec<Value>> {
    let identifiers: Vec<Value> = ids.iter().map(|id| json!({ "id": id })).collect();
    collection(outside, &identifiers, CARD_LIFETIME, now).await
}

/// Cards for these names, asked for by name in the same batches: the card the batch answers with
/// is the answer, no nicer printing is asked for, and a name Scryfall does not know is simply
/// not answered.
pub async fn by_names(outside: &Outside, names: &[String]) -> AppResult<Vec<Value>> {
    let identifiers: Vec<Value> = names
        .iter()
        .map(|name| json!({ "name": lookup_name(name) }))
        .collect();
    collection(outside, &identifiers, SEARCH_LIFETIME, false).await
}

pub fn is_token(card: &Value) -> bool {
    matches!(str_of(card, "layout"), "token" | "double_faced_token")
        || str_of(card, "type_line").starts_with("Token")
}

/// The art alone, cropped from the front face, for a deck's cover.
pub fn art(card: &Value) -> Option<String> {
    let uris = card
        .get("image_uris")
        .or_else(|| card.pointer("/card_faces/0/image_uris"))?;
    proxied(uris.get("art_crop").and_then(Value::as_str)?)
}

/// Whether a card has a second face with its own image.
pub(crate) fn has_back(card: &Value) -> bool {
    card.get("image_uris").is_none() && card.pointer("/card_faces/1/image_uris").is_some()
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map_or_else(Vec::new, |a| {
        a.iter()
            .filter_map(|x| x.as_str().map(str::to_owned))
            .collect()
    })
}

pub fn view(card: &Value) -> CardView {
    let first = card.pointer("/card_faces/0");
    let field = |key: &str| {
        card.get(key)
            .and_then(Value::as_str)
            .or_else(|| first.and_then(|f| f.get(key)).and_then(Value::as_str))
            .unwrap_or_default()
            .to_owned()
    };
    CardView {
        id: str_of(card, "id").to_owned(),
        oracle_id: oracle_id(card).map(str::to_owned),
        name: str_of(card, "name").to_owned(),
        mana_cost: field("mana_cost"),
        cmc: card.get("cmc").and_then(Value::as_f64).unwrap_or(0.0),
        type_line: field("type_line"),
        colors: strings(
            card.get("colors")
                .or_else(|| first.and_then(|f| f.get("colors"))),
        ),
        color_identity: strings(card.get("color_identity")),
        set: str_of(card, "set").to_owned(),
        set_name: str_of(card, "set_name").to_owned(),
        collector_number: str_of(card, "collector_number").to_owned(),
        rarity: str_of(card, "rarity").to_owned(),
        lang: str_of(card, "lang").to_owned(),
        layout: str_of(card, "layout").to_owned(),
        oracle_text: card.get("oracle_text").and_then(Value::as_str).map_or_else(
            || {
                card.get("card_faces")
                    .and_then(Value::as_array)
                    .map_or_else(Vec::new, |faces| {
                        faces.iter().map(|f| str_of(f, "oracle_text")).collect()
                    })
                    .join("\n\n")
            },
            str::to_owned,
        ),
        flavor_name: card
            .get("flavor_name")
            .or_else(|| card.pointer("/card_faces/0/flavor_name"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        image: face_image(card, 0),
        back_image: if has_back(card) {
            face_image(card, 1)
        } else {
            None
        },
        legalities: card.get("legalities").cloned().unwrap_or(Value::Null),
        price_usd: card
            .pointer("/prices/usd")
            .and_then(Value::as_str)
            .map(str::to_owned),
        produced_mana: strings(card.get("produced_mana")),
        game_changer: flag(card, "game_changer"),
        artist: field("artist"),
        frame: str_of(card, "frame").to_owned(),
        frame_effects: strings(card.get("frame_effects")),
        border_color: str_of(card, "border_color").to_owned(),
        full_art: flag(card, "full_art"),
        edhrec_rank: card.get("edhrec_rank").and_then(Value::as_u64),
        released_at: str_of(card, "released_at").to_owned(),
        prices: card.get("prices").cloned().unwrap_or(Value::Null),
        keywords: strings(card.get("keywords")),
        power: card
            .get("power")
            .or_else(|| first.and_then(|f| f.get("power")))
            .and_then(Value::as_str)
            .map(str::to_owned),
        toughness: card
            .get("toughness")
            .or_else(|| first.and_then(|f| f.get("toughness")))
            .and_then(Value::as_str)
            .map(str::to_owned),
        loyalty: card
            .get("loyalty")
            .or_else(|| first.and_then(|f| f.get("loyalty")))
            .and_then(Value::as_str)
            .map(str::to_owned),
        reserved: flag(card, "reserved"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_match_faces_and_split_cards() {
        let dfc = json!({"name": "Delver of Secrets // Insectile Aberration", "card_faces": [{"name": "Delver of Secrets"}, {"name": "Insectile Aberration"}]});
        assert!(named(&dfc, "Delver of Secrets"));
        assert!(named(&dfc, "delver of secrets // insectile aberration"));
        assert!(named(&json!({"name": "Fire // Ice"}), "Fire/Ice"));
        assert!(!named(&json!({"name": "Fireball"}), "Fire"));
    }

    #[test]
    fn backs_only_for_two_imaged_faces() {
        assert!(has_back(
            &json!({"card_faces": [{"image_uris": {}}, {"image_uris": {}}]})
        ));
        // A split card has faces but one image.
        assert!(!has_back(
            &json!({"image_uris": {}, "card_faces": [{}, {}]})
        ));
    }

    #[test]
    fn regular_booster_printings_come_first() {
        let special = json!({"set": "msc", "set_type": "commander", "border_color": "black", "booster": false});
        let showcase = json!({"set": "x", "set_type": "expansion", "border_color": "black", "frame_effects": ["showcase"], "booster": true});
        let borderless = json!({"set": "y", "set_type": "expansion", "border_color": "borderless", "booster": true});
        let secret_lair =
            json!({"set": "sld", "set_type": "box", "border_color": "black", "booster": false});
        let regular =
            json!({"set": "dmr", "set_type": "masters", "border_color": "black", "booster": true});
        let the_list =
            json!({"set": "plst", "set_type": "masters", "border_color": "black", "booster": true});
        let newest_first = [
            special.clone(),
            showcase,
            borderless,
            secret_lair,
            the_list,
            regular.clone(),
        ];
        assert_eq!(best_default(&newest_first), Some(&regular));
        // A new set's booster flag can lag: a main set printing still beats a Commander deck one.
        let new_set = json!({"set": "sos", "set_type": "expansion", "border_color": "black", "booster": false});
        assert_eq!(
            best_default(&[special.clone(), new_set.clone()]),
            Some(&new_set)
        );
        // A Commander-only card has no booster printing: the newest regular one is taken.
        assert_eq!(best_default(std::slice::from_ref(&special)), Some(&special));
    }

    #[test]
    fn split_names_look_up_by_their_front() {
        assert_eq!(lookup_name("Fire // Ice"), "Fire");
        assert_eq!(lookup_name("Delver of Secrets"), "Delver of Secrets");
    }

    #[test]
    fn a_pasted_set_stays_inside_its_own_piece_of_the_address() {
        // A set carrying `/`, `?`, `#` and a walk of dots stays one piece of the address: the
        // pieces do not change, and no query or fragment opens.
        let url = card_url("../a?b#c/d", "123", "en");
        assert_eq!(
            url,
            "https://api.scryfall.com/cards/%2E%2E%2Fa%3Fb%23c%2Fd/123/en"
        );
        let rest = url.strip_prefix("https://api.scryfall.com/cards/").unwrap();
        assert_eq!(rest.split('/').count(), 3);
        // And a set that is only a walk stays one piece too.
        assert_eq!(
            card_url("..", "1", "en"),
            "https://api.scryfall.com/cards/%2E%2E/1/en"
        );
        // What Scryfall's own codes are made of stands as it is.
        assert_eq!(
            card_url("dmr", "123", "en"),
            "https://api.scryfall.com/cards/dmr/123/en"
        );
    }

    #[test]
    fn made_parts_take_tokens_and_emblems_and_leave_the_rest() {
        // The one function for what a card makes: a token (component token, type line Token) and
        // an emblem (type line Emblem), however the part is component; the card itself, a dungeon,
        // The Monarch and every other helper are left out.
        let card = json!({"id": "a", "all_parts": [
            {"id": "a", "component": "core", "name": "Pia", "type_line": "Legendary Creature"},
            {"id": "t1", "component": "token", "name": "Thopter", "type_line": "Token Artifact"},
            {"id": "e1", "component": "combo_piece", "name": "Emblem", "type_line": "Emblem - Strategy"},
            {"id": "d", "component": "expand", "name": "Undercity", "type_line": "Dungeon"},
            {"id": "m", "component": "sample", "name": "The Monarch", "type_line": "Card"}]});
        assert_eq!(
            made_parts(&card),
            vec![
                ("t1".to_owned(), "Thopter".to_owned()),
                ("e1".to_owned(), "Emblem".to_owned()),
            ]
        );
        assert_eq!(made_parts(&json!({"id": "b"})), Vec::new());
    }

    #[test]
    fn tokens_avoid_secret_lair() {
        assert!(!good_token(&json!({"set_type": "box"})));
        assert!(good_token(&json!({"set_type": "token"})));
    }

    #[test]
    fn defaults_skip_digital_promo_and_novelty() {
        assert!(good_default(
            &json!({"set_type": "expansion", "games": ["paper", "mtgo"]})
        ));
        assert!(!good_default(
            &json!({"set_type": "expansion", "digital": true})
        ));
        assert!(!good_default(&json!({"set_type": "core", "promo": true})));
        assert!(!good_default(&json!({"set_type": "funny"})));
        assert!(!good_default(
            &json!({"set_type": "expansion", "games": ["mtgo"]})
        ));
    }

    #[test]
    fn images_go_through_the_proxy() {
        assert_eq!(
            proxied("https://cards.scryfall.io/normal/front/a/5/a577ba08.jpg?1783908078")
                .as_deref(),
            Some("/img/scryfall/normal/front/a/5/a577ba08.jpg?v=1783908078")
        );
        assert_eq!(proxied("https://elsewhere.example/x.jpg"), None);
        let dfc = json!({"layout": "transform", "card_faces": [
            {"name": "A", "image_uris": {"normal": "https://cards.scryfall.io/normal/front/x/y/1.jpg"}},
            {"name": "B", "image_uris": {"normal": "https://cards.scryfall.io/normal/back/x/y/1.jpg"}}]});
        let v = view(&dfc);
        assert_eq!(
            v.image.as_deref(),
            Some("/img/scryfall/normal/front/x/y/1.jpg")
        );
        assert_eq!(
            v.back_image.as_deref(),
            Some("/img/scryfall/normal/back/x/y/1.jpg")
        );
    }

    /// A store with nothing kept, and the outside that reads it, for the tests that stand an
    /// answer in it.
    async fn store() -> (tempfile::TempDir, sqlx::SqlitePool, Outside) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path()).await.unwrap();
        let outside = Outside::new(db.clone()).unwrap();
        (dir, db, outside)
    }

    /// Stands a collection answer in the store for exactly these identifiers, in this order,
    /// under the key the ask goes out with.
    async fn seed_collection(db: &sqlx::SqlitePool, identifiers: Value, cards: &[Value]) {
        let req = Request::post(
            Source::Scryfall,
            format!("{API}/cards/collection"),
            json!({ "identifiers": identifiers }),
            CARD_LIFETIME,
        );
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
        )
        .bind(req.cache_key())
        .bind(json!({ "object": "list", "data": cards }).to_string())
        .bind(now() + 3600)
        .execute(db)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn two_lines_with_one_name_take_the_one_answer_scryfall_gives() {
        // Scryfall answers a card asked for twice only once; both lines still take the one
        // answer, and neither is missed for a printing the answer never held.
        let (_dir, db, outside) = store().await;
        seed_collection(
            &db,
            json!([{ "name": "Swamp" }, { "name": "Swamp" }]),
            &[json!({
                "id": "swamp-1", "oracle_id": "oracle-swamp", "name": "Swamp",
                "set": "sta", "collector_number": "1", "layout": "normal",
                "type_line": "Card", "booster": true, "border_color": "black",
                "set_type": "expansion", "games": ["paper"],
            })],
        )
        .await;
        let lines = crate::decklist::parse("1 Swamp\n1 Swamp (SLD) 100\n").lines;
        let found = resolve(&outside, &lines, By::Name).await.unwrap();
        assert!(found.iter().all(Result::is_ok), "{found:?}");
        for r in &found {
            assert_eq!(str_of(r.as_ref().unwrap(), "id"), "swamp-1");
        }
    }

    #[tokio::test]
    async fn a_token_with_a_set_and_number_is_asked_for_by_them() {
        // The token is asked for by its set and its number, which name the exact printing; its
        // name alone could answer as another token or another card.
        let (_dir, db, outside) = store().await;
        seed_collection(
            &db,
            json!([{ "set": "tdmu", "collector_number": "5" }]),
            &[json!({
                "id": "soldier-token", "oracle_id": "oracle-soldier", "name": "Soldier",
                "set": "tdmu", "collector_number": "5", "layout": "token",
                "type_line": "Token Creature - Soldier", "games": ["paper"],
            })],
        )
        .await;
        let lines = crate::decklist::parse("1 t:Soldier (TDMU) 5\n").lines;
        let found = resolve(&outside, &lines, By::Name).await.unwrap();
        assert_eq!(str_of(found[0].as_ref().unwrap(), "id"), "soldier-token");
    }

    #[tokio::test]
    async fn names_are_asked_seventy_five_at_a_time_and_the_batch_answers_them() {
        // The Combos window's names go through the one batch ask, seventy-five at a time, and
        // the card the batch answers with is the card shown: no search per card.
        let (_dir, db, outside) = store().await;
        let names: Vec<String> = (0..76).map(|i| format!("Card {i}")).collect();
        let ids: Vec<Value> = names.iter().map(|n| json!({ "name": n })).collect();
        let cards: Vec<Value> = names
            .iter()
            .map(|n| json!({ "id": n, "name": n }))
            .collect();
        seed_collection(&db, json!(ids[..75]), &cards[..75]).await;
        seed_collection(&db, json!(ids[75..]), &cards[75..]).await;
        let found = by_names(&outside, &names).await.unwrap();
        assert_eq!(found.len(), 76);
        assert_eq!(str_of(&found[0], "id"), "Card 0");
        assert_eq!(str_of(&found[75], "id"), "Card 75");
    }

    #[tokio::test]
    async fn the_nicer_printing_is_asked_once_for_a_name_carried_by_two_lines() {
        // Two lines of one name whose answer is not a regular booster printing: the nicer
        // printing is asked for once for the name in this list, and both lines take it.
        let (_dir, db, outside) = store().await;
        // A Secret Lair printing: not a regular booster printing, so the nicer one is asked for.
        let special = json!({
            "id": "sol-sld", "oracle_id": "oracle-sol", "name": "Sol Ring",
            "set": "sld", "collector_number": "221", "layout": "normal",
            "type_line": "Card", "booster": false, "border_color": "black",
            "set_type": "box", "games": ["paper"],
        });
        seed_collection(
            &db,
            json!([{ "name": "Sol Ring" }, { "name": "Sol Ring" }]),
            &[special],
        )
        .await;
        // The search `default_printing` runs, answered with the regular printing. The address is
        // built as `search_all` builds it, so the ask stands under this key.
        let q = format!("{} game:paper -is:promo -is:digital", quoted("Sol Ring"));
        let url = reqwest::Url::parse_with_params(
            &format!("{API}/cards/search"),
            &[
                ("q", q.as_str()),
                ("unique", "prints"),
                ("order", "released"),
                ("dir", "desc"),
                ("include_extras", "true"),
            ],
        )
        .unwrap();
        let nicer = json!({
            "id": "sol-sta", "oracle_id": "oracle-sol", "name": "Sol Ring",
            "set": "sta", "collector_number": "1", "layout": "normal",
            "type_line": "Card", "booster": true, "border_color": "black",
            "set_type": "expansion", "games": ["paper"],
        });
        let req = Request::get(Source::Scryfall, url.as_str(), SEARCH_LIFETIME);
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
        )
        .bind(req.cache_key())
        .bind(json!({ "object": "list", "data": [nicer] }).to_string())
        .bind(now() + 3600)
        .execute(&db)
        .await
        .unwrap();
        let lines = crate::decklist::parse("1 Sol Ring\n1 Sol Ring (SLD) 221\n").lines;
        let found = resolve(&outside, &lines, By::Name).await.unwrap();
        assert!(found.iter().all(Result::is_ok), "{found:?}");
        for r in &found {
            assert_eq!(str_of(r.as_ref().unwrap(), "id"), "sol-sta");
        }
    }

    #[test]
    fn a_list_batch_answer_is_kept_a_day_not_a_week() {
        // A batch answer that says a card is not found must not stand for a week: the batch
        // answer for a list is kept as long as a search, one day, so a card Scryfall has only
        // just added is asked for again the next day. Card data asked for by id keeps its week,
        // for work that reads printings rather than a list's misses.
        assert_eq!(SEARCH_LIFETIME, Duration::from_hours(24));
        assert_eq!(CARD_LIFETIME, Duration::from_hours(7 * 24));
        assert!(SEARCH_LIFETIME < CARD_LIFETIME);
    }
}
