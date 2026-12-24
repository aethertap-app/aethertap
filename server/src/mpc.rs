//! MPC Autofill: community scans of a card, searched by name. Its images are Google Drive files,
//! fetched through the `/img/mpc/` proxy like every other image.

use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::outside::{Freshness, Request, Source};

const API: &str = "https://mpcfill.com/2";
const SOURCES_LIFETIME: Duration = Duration::from_hours(7 * 24);
const SEARCH_LIFETIME: Duration = Duration::from_hours(24);
/// Ids asked about per details call.
const DETAILS_BATCH: usize = 100;
/// shortcut: the first 500 scans of a name only (Sol Ring has 730); page further if a card needs it.
const RESULTS_MAX: usize = 500;

#[derive(Deserialize, utoipa::IntoParams)]
pub struct MpcQuery {
    /// The card's name, as Scryfall writes it.
    name: String,
    /// Look among tokens instead of cards.
    #[serde(default)]
    token: bool,
    /// At most this many scans, the best ranked first; 500 at most.
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct MpcCard {
    /// The Google Drive id, served at `/img/mpc/<id>`.
    id: String,
    name: String,
    dpi: u32,
    /// Bytes.
    size: u64,
    language: String,
    /// The contributor.
    source: String,
    tags: Vec<String>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct MpcResults {
    cards: Vec<MpcCard>,
    /// Every scan MPC Autofill has for the name, including those not returned.
    total: usize,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn card(v: &Value) -> Option<MpcCard> {
    Some(MpcCard {
        id: v.get("identifier")?.as_str()?.to_owned(),
        name: text(v, "name"),
        dpi: v
            .get("dpi")
            .and_then(Value::as_u64)
            .and_then(|d| u32::try_from(d).ok())
            .unwrap_or(0),
        size: v.get("size").and_then(Value::as_u64).unwrap_or(0),
        language: text(v, "language"),
        source: text(v, "sourceName"),
        tags: v
            .get("tags")
            .and_then(Value::as_array)
            .map_or_else(Vec::new, |t| {
                t.iter()
                    .filter_map(|x| x.as_str().map(str::to_owned))
                    .collect()
            }),
    })
}

/// Every scan MPC Autofill has for a card's name, from every contributor, best first.
#[utoipa::path(get, path = "/api/mpc/search", params(MpcQuery), responses((status = OK, body = MpcResults)))]
pub async fn search(
    State(state): State<AppState>,
    Query(query): Query<MpcQuery>,
) -> AppResult<Json<MpcResults>> {
    let name = query.name.trim().to_lowercase();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(AppError::bad("Name must be 1 to 200 characters"));
    }
    let outside = &state.outside;
    let kind = if query.token { "TOKEN" } else { "CARD" };
    let queries = [json!({ "query": name, "cardType": kind })];
    let found = editor_search(
        outside,
        search_request(&queries, &all_sources(outside).await?, &[], None),
    )
    .await?;
    // The answer is keyed by the query as MPC Autofill normalised it; there is only one.
    let ids: Vec<Value> = found
        .get("results")
        .and_then(Value::as_object)
        .and_then(|r| r.values().next())
        .and_then(|q| q.get(kind))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // Details are asked for a whole batch at a time, so the last one is filled up.
    let wanted = query.limit.unwrap_or(RESULTS_MAX).clamp(1, RESULTS_MAX);
    let best = &ids[..ids.len().min(wanted.next_multiple_of(DETAILS_BATCH))];
    let scans = scan_details(outside, best).await?;
    let cards = best
        .iter()
        .filter_map(|id| scans.get(id.as_str()?))
        .filter_map(card)
        .collect();
    Ok(Json(MpcResults {
        cards,
        total: ids.len(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_scan() {
        let v = json!({"identifier": "1mff", "name": "Skithiryx (Borderless)", "dpi": 1200,
            "size": 2_760_485, "language": "EN", "sourceName": "JohnPrime", "tags": ["Borderless"]});
        let c = card(&v).unwrap();
        assert_eq!(
            (c.id.as_str(), c.dpi, c.source.as_str()),
            ("1mff", 1200, "JohnPrime")
        );
        assert_eq!(c.tags, vec!["Borderless".to_owned()]);
        assert!(card(&json!({"name": "no id"})).is_none());
    }

    #[test]
    fn preferred_ids_come_first_without_duplicates() {
        let ids = |v: &[&str]| -> Vec<Value> { v.iter().map(|s| json!(s)).collect() };
        // Preferred first, the rest after them.
        assert_eq!(
            merge_ids(&ids(&["p1", "p2"]), &ids(&["n1", "n2"]), 40),
            ids(&["p1", "p2", "n1", "n2"])
        );
        // A scan in both lists is kept once, in its preferred place.
        assert_eq!(
            merge_ids(&ids(&["a", "b"]), &ids(&["b", "c"]), 40),
            ids(&["a", "b", "c"])
        );
        // The list is cut at `keep`, after the preferred ids.
        assert_eq!(
            merge_ids(&ids(&["a", "b"]), &ids(&["c", "d", "e"]), 3),
            ids(&["a", "b", "c"])
        );
        // Nothing preferred: the normal order stands, as if there had been one search.
        assert_eq!(
            merge_ids(&[], &ids(&["c", "a", "b"]), 40),
            ids(&["c", "a", "b"])
        );
    }

    #[test]
    fn the_batch_joins_the_searches_in_order() {
        let ids = |v: &[&str]| -> Vec<Value> { v.iter().map(|s| json!(s)).collect() };
        // The first search's ids keep their place ahead of the later ones'.
        assert_eq!(
            joined_ids(&[ids(&["t1"]), ids(&["c1"]), ids(&["a1"])], 40),
            ids(&["t1", "c1", "a1"])
        );
        // A scan in two searches is kept once, in its first place.
        assert_eq!(
            joined_ids(&[ids(&["a", "b"]), ids(&["b", "c"])], 40),
            ids(&["a", "b", "c"])
        );
        // The list is cut at `keep`, after the first searches' ids.
        assert_eq!(
            joined_ids(&[ids(&["a", "b"]), ids(&["c", "d"])], 3),
            ids(&["a", "b", "c"])
        );
        // No search ran: nothing was found.
        assert_eq!(joined_ids(&[], 40), ids(&[]));
    }

    #[test]
    fn search_request_carries_the_tags_and_the_floor() {
        let body = search_request(
            &[json!({"query": "sol ring"})],
            &[json!([1, true])],
            &["Retro".to_owned(), "Full Art".to_owned()],
            Some(600),
        );
        let filter = &body["searchSettings"]["filterSettings"];
        assert_eq!(filter["includesTags"], json!(["Retro", "Full Art"]));
        assert_eq!(filter["minimumDPI"], json!(600));
        assert_eq!(
            body["searchSettings"]["sourceSettings"]["sources"],
            json!([[1, true]])
        );
        // Nothing asked: no tags and no floor.
        let plain = search_request(&[], &[], &[], None);
        let filter = &plain["searchSettings"]["filterSettings"];
        assert_eq!(filter["includesTags"], json!([]));
        assert_eq!(filter["minimumDPI"], json!(0));
    }

    #[test]
    fn a_preference_list_holds_20_trimmed_names() {
        let ok = checked_list(&[" Retro ".to_owned(), "Full Art".to_owned()]).unwrap();
        assert_eq!(ok, vec!["Retro".to_owned(), "Full Art".to_owned()]);
        assert_eq!(checked_list(&[]).unwrap(), Vec::<String>::new());
        // More than 20, an empty one or one over 100 characters is refused.
        let many: Vec<String> = (0..21).map(|i| format!("c{i}")).collect();
        assert!(checked_list(&many).is_err());
        assert!(checked_list(&[String::new()]).is_err());
        assert!(checked_list(&[" ".to_owned()]).is_err());
        assert!(checked_list(&["x".repeat(101)]).is_err());
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct Lists {
    /// Every contributor, by name.
    contributors: Vec<String>,
    /// Every tag, flattened from MPC Autofill's tree.
    tags: Vec<String>,
}

fn tag_names(nodes: &[Value], out: &mut Vec<String>) {
    for node in nodes {
        if let Some(name) = node.get("name").and_then(Value::as_str) {
            out.push(name.to_owned());
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            tag_names(children, out);
        }
    }
}

/// The contributors and tags MPC Autofill has, for choosing which art to prefer.
#[utoipa::path(get, path = "/api/mpc/lists", responses((status = OK, body = Lists)))]
pub async fn lists(State(state): State<AppState>) -> AppResult<Json<Lists>> {
    let outside = &state.outside;
    let mut contributors: Vec<String> = contributors(outside)
        .await?
        .iter()
        .map(|s| text(s, "name"))
        .collect();
    contributors.sort_by_key(|n| n.to_lowercase());
    contributors.dedup();
    let tree = outside
        .json(
            Request::get(
                Source::MpcAutofill,
                format!("{API}/tags/"),
                SOURCES_LIFETIME,
            ),
            Freshness::Page,
        )
        .await?;
    let mut tags = Vec::new();
    tag_names(
        tree.get("tags")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice),
        &mut tags,
    );
    tags.sort_by_key(|n| n.to_lowercase());
    tags.dedup();
    Ok(Json(Lists { contributors, tags }))
}

/// Letters and digits only, lower case: how answers are matched to the names asked for.
fn normalize(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Every contributor, as MPC Autofill describes them.
async fn contributors(outside: &crate::outside::Outside) -> AppResult<Vec<Value>> {
    let sources = outside
        .json(
            Request::get(
                Source::MpcAutofill,
                format!("{API}/sources/"),
                SOURCES_LIFETIME,
            ),
            Freshness::Page,
        )
        .await?;
    Ok(sources
        .get("results")
        .and_then(Value::as_object)
        .map_or_else(Vec::new, |r| r.values().cloned().collect()))
}

/// Contributors in the `[pk, true]` shape a search asks for.
fn asked_for<'a>(contributors: impl Iterator<Item = &'a Value>) -> Vec<Value> {
    contributors
        .filter_map(|s| s.get("pk"))
        .map(|pk| json!([pk, true]))
        .collect()
}

/// The contributors named `names`, as MPC Autofill describes them; the names it does not have
/// are dropped. Nothing when none of them is MPC Autofill's.
async fn named_sources(
    outside: &crate::outside::Outside,
    names: &[String],
) -> AppResult<Vec<Value>> {
    let all = contributors(outside).await?;
    Ok(asked_for(
        all.iter()
            .filter(|s| names.iter().any(|n| text(s, "name") == *n)),
    ))
}

/// The `editorSearch` body for `queries`: `sources` are the contributors searched, `tags`, when
/// any given, keeps only scans carrying one of them, and `min_dpi` is the resolution floor.
fn search_request(
    queries: &[Value],
    sources: &[Value],
    tags: &[String],
    min_dpi: Option<u32>,
) -> Value {
    json!({
        "searchSettings": {
            "searchTypeSettings": { "fuzzySearch": false, "filterCardbacks": false },
            "sourceSettings": { "sources": sources },
            "filterSettings": {
                "minimumDPI": min_dpi.unwrap_or(0), "maximumDPI": 10000, "maximumSize": 1000,
                "languages": [],
                "includesTags": json!(tags),
                "excludesTags": ["NSFW"]
            }
        },
        "queries": queries
    })
}

async fn editor_search(outside: &crate::outside::Outside, request: Value) -> AppResult<Value> {
    outside
        .json(
            Request::post(
                Source::MpcAutofill,
                format!("{API}/editorSearch/"),
                request,
                SEARCH_LIFETIME,
            ),
            Freshness::Fresh,
        )
        .await
}

/// The details of `ids`, in batches, keyed by id.
async fn scan_details(
    outside: &crate::outside::Outside,
    ids: &[Value],
) -> AppResult<std::collections::HashMap<String, Value>> {
    let mut scans = std::collections::HashMap::new();
    for chunk in ids.chunks(DETAILS_BATCH) {
        let details = outside
            .json(
                Request::post(
                    Source::MpcAutofill,
                    format!("{API}/cards/"),
                    json!({ "cardIdentifiers": chunk }),
                    SEARCH_LIFETIME,
                ),
                Freshness::Fresh,
            )
            .await?;
        if let Some(by_id) = details.get("results").and_then(Value::as_object) {
            for (id, v) in by_id {
                scans.insert(id.clone(), v.clone());
            }
        }
    }
    Ok(scans)
}

/// The ids kept for one name: the preferred ones first, then the rest, each once, `keep` at most.
fn merge_ids(preferred: &[Value], normal: &[Value], keep: usize) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for id in preferred.iter().chain(normal.iter()) {
        if out.len() == keep {
            break;
        }
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    out
}

/// The ids kept for one name over the searches that ran: the first search's ids first, then the
/// next search's, each once, `keep` at most.
fn joined_ids(searches: &[Vec<Value>], keep: usize) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for ids in searches {
        out = merge_ids(&out, ids, keep);
    }
    out
}

/// The named preferences, ready to search: each one trimmed. More than 20 names in a list, or a
/// list holding an empty or too long name, is refused.
fn checked_list(list: &[String]) -> AppResult<Vec<String>> {
    if list.len() > 20
        || list
            .iter()
            .any(|s| s.trim().is_empty() || s.trim().chars().count() > 100)
    {
        return Err(AppError::bad("At most 20 names, each 1 to 100 characters"));
    }
    Ok(list.iter().map(|s| s.trim().to_owned()).collect())
}

/// Every contributor, each asked for: MPC Autofill searches only the sources it is given.
async fn all_sources(outside: &crate::outside::Outside) -> AppResult<Vec<Value>> {
    Ok(asked_for(contributors(outside).await?.iter()))
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    /// Card names as Scryfall writes them, 20 at most.
    names: Vec<String>,
    #[serde(default)]
    token: bool,
    /// The best ranked scans kept per name; 40 by default, 100 at most.
    #[serde(default)]
    limit: Option<usize>,
    /// Prefer scans carrying any of these MPC Autofill tags, 20 at most; searched first so the
    /// cut never drops them.
    #[serde(default)]
    tags: Vec<String>,
    /// Prefer scans by these contributors, 20 at most; searched first so the cut never drops
    /// them.
    #[serde(default)]
    contributors: Vec<String>,
    /// The resolution floor MPC Autofill applies; none leaves every scan in.
    #[serde(default)]
    min_dpi: Option<u32>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct BatchResults {
    /// The scans of each name, keyed by the name as it was asked for.
    results: std::collections::BTreeMap<String, Vec<MpcCard>>,
}

/// The best scans of many cards in a few requests: the searches the preferences ask for, then
/// their details together. Used to pick art for a whole print without being asked to slow down.
/// There is no search behind the filtered ones: an empty answer says nothing matched.
#[utoipa::path(post, path = "/api/mpc/batch", request_body = Batch, responses((status = OK, body = BatchResults)))]
pub async fn batch(
    State(state): State<AppState>,
    axum::Json(body): axum::Json<Batch>,
) -> AppResult<Json<BatchResults>> {
    if body.names.is_empty()
        || body.names.len() > 20
        || body
            .names
            .iter()
            .any(|n| n.trim().is_empty() || n.chars().count() > 200)
    {
        return Err(AppError::bad("1 to 20 names, each 1 to 200 characters"));
    }
    let tags = checked_list(&body.tags)?;
    let contributors = checked_list(&body.contributors)?;
    if body.min_dpi.is_some_and(|d| d > 10_000) {
        return Err(AppError::bad("Minimum DPI must be 0 to 10000"));
    }
    let outside = &state.outside;
    let kind = if body.token { "TOKEN" } else { "CARD" };
    let queries: Vec<Value> = body
        .names
        .iter()
        .map(|n| json!({ "query": n.trim().to_lowercase(), "cardType": kind }))
        .collect();
    let keep = body.limit.unwrap_or(40).clamp(1, 100);
    let all = all_sources(outside).await?;
    // The contributors MPC Autofill has among the names given; the ones it does not have are
    // dropped, and when none of them is MPC Autofill's the contributor searches find nothing.
    let known = if contributors.is_empty() {
        all.clone()
    } else {
        named_sources(outside, &contributors).await?
    };
    // The searches to run, in the order their ids are joined: the contributors' own first with
    // the tags, then theirs with any tag, then every contributor with the tags.
    let mut searches: Vec<(Vec<Value>, Vec<String>)> = Vec::new();
    if !contributors.is_empty() && !known.is_empty() {
        if !tags.is_empty() {
            searches.push((known.clone(), tags.clone()));
        }
        searches.push((known.clone(), Vec::new()));
        if !tags.is_empty() {
            searches.push((all.clone(), tags.clone()));
        }
    } else if !tags.is_empty() || contributors.is_empty() {
        // One search over every contributor, with the tags when any were given.
        searches.push((all, tags));
    }
    let mut answers = Vec::with_capacity(searches.len());
    for (sources, search_tags) in searches {
        answers.push(
            editor_search(
                outside,
                search_request(&queries, &sources, &search_tags, body.min_dpi),
            )
            .await?,
        );
    }
    let ids_of = |answer: &Value, name: &str| -> Vec<Value> {
        let want = normalize(name);
        answer
            .get("results")
            .and_then(Value::as_object)
            .and_then(|r| r.iter().find(|(k, _)| normalize(k) == want))
            .and_then(|(_, q)| q.get(kind))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut ids_by_name: Vec<(String, Vec<Value>)> = Vec::new();
    for name in &body.names {
        let found: Vec<Vec<Value>> = answers.iter().map(|a| ids_of(a, name)).collect();
        ids_by_name.push((name.clone(), joined_ids(&found, keep)));
    }
    let all_ids: Vec<Value> = ids_by_name
        .iter()
        .flat_map(|(_, ids)| ids.clone())
        .collect();
    let scans = scan_details(outside, &all_ids).await?;
    let results = ids_by_name
        .into_iter()
        .map(|(name, ids)| {
            let cards = ids
                .iter()
                .filter_map(|id| scans.get(id.as_str()?))
                .filter_map(card)
                .collect();
            (name, cards)
        })
        .collect();
    Ok(Json(BatchResults { results }))
}
