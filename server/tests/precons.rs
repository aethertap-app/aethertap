//! Preconstructed decks from MTGJSON: the list, and the making of one as a deck of the signed-in
//! user. No test reaches MTGJSON or Scryfall: their answers stand in the outside cache under the
//! keys the handlers fetch with.
mod common;
use std::net::SocketAddr;

use aethertap::identity::CSRF_HEADER;
use aethertap::time;
use aethertap::{AppState, http};
use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use argon2::password_hash::phc::PasswordHash;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use tempfile::TempDir;
use tower::ServiceExt;

const DECKLIST: &str = "https://mtgjson.com/api/v5/DeckList.json";
const COLLECTION: &str = "https://api.scryfall.com/cards/collection";

/// The address a deck file is asked for, built the way the handler builds it.
fn deck_url(file: &str) -> String {
    format!("https://mtgjson.com/api/v5/decks/{file}.json")
}

/// The cache key a request stands under, as the outside cache keeps it: the method, a space, the
/// URL, and for a body a newline and the body exactly as it is sent.
fn cache_key(method: &str, url: &str, body: Option<&Value>) -> String {
    let mut h = Sha256::new();
    h.update(method.as_bytes());
    h.update(b" ");
    h.update(url);
    if let Some(body) = body {
        h.update(b"\n");
        h.update(body.to_string());
    }
    hex::encode(h.finalize())
}

struct Instance {
    _dir: TempDir,
    state: AppState,
    password: String,
}
impl Instance {
    /// A fresh install whose admin account has a random password.
    async fn new() -> Self {
        let dir = TempDir::new().unwrap();
        let state = aethertap::start(dir.path()).await.unwrap();
        let password = common::password();
        let hash: PasswordHash = Argon2::default()
            .hash_password(password.as_bytes())
            .unwrap();
        sqlx::query("UPDATE users SET password_hash = ?, must_change = ? WHERE id = 1")
            .bind(hash.to_string())
            .bind(0i64)
            .execute(&state.db)
            .await
            .unwrap();
        Self {
            _dir: dir,
            state,
            password,
        }
    }
    fn router(&self) -> Router {
        http::app(self.state.clone())
            .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 9], 4000))))
    }
    async fn send(&self, req: Request<Body>) -> axum::response::Response {
        self.router().oneshot(req).await.unwrap()
    }
    async fn sign_in(&self) -> String {
        let body = format!(r#"{{"username":"admin","password":"{}"}}"#, self.password);
        let res = self
            .send(write(Method::POST, "/api/auth/sign-in", &body))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }
    /// Stands a kept GET answer in the cache, fresh for an hour.
    async fn seed_get(&self, source: &str, url: &str, answer: &Value) {
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES (?, ?, ?, 1, ?)",
        )
        .bind(source)
        .bind(cache_key("GET", url, None))
        .bind(answer.to_string())
        .bind(time::now() + 3600)
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// Stands a Scryfall collection answer in the cache, for exactly these ids in this order.
    async fn seed_collection(&self, ids: &[&str], cards: &[Value]) {
        let body = json!({
            "identifiers": ids.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>()
        });
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
        )
        .bind(cache_key("POST", COLLECTION, Some(&body)))
        .bind(json!({ "object": "list", "data": cards }).to_string())
        .bind(time::now() + 3600)
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// The deck rows of one deck, in insertion order.
    async fn deck_rows(&self, deck: i64) -> Vec<(String, String, i64)> {
        sqlx::query(
            "SELECT board, scryfall_id, quantity FROM deck_cards WHERE deck_id = ? ORDER BY id",
        )
        .bind(deck)
        .fetch_all(&self.state.db)
        .await
        .unwrap()
        .into_iter()
        .map(|r| {
            (
                r.get::<String, _>(0),
                r.get::<String, _>(1),
                r.get::<i64, _>(2),
            )
        })
        .collect()
    }
    /// The cache keys of one source, in order.
    async fn cached_keys(&self, source: &str) -> Vec<String> {
        sqlx::query_scalar("SELECT key FROM outside_cache WHERE source = ? ORDER BY key")
            .bind(source)
            .fetch_all(&self.state.db)
            .await
            .unwrap()
    }
    /// How many decks exist.
    async fn deck_count(&self) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM decks")
            .fetch_one(&self.state.db)
            .await
            .unwrap()
    }
    /// Makes the file as a deck of the cookie's user.
    async fn make(&self, cookie: &str, file: &str) -> (StatusCode, Value) {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/precons",
                    &json!({ "file": file }).to_string(),
                ),
                cookie,
            ))
            .await;
        let status = res.status();
        (status, serde_json::from_str(&text(res).await).unwrap())
    }
}

fn write(method: Method, path: &str, json: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header(CSRF_HEADER, "1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json.to_owned()))
        .unwrap()
}
fn get(path: &str, cookie: Option<&str>) -> Request<Body> {
    let mut b = Request::builder().uri(path);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(Body::empty()).unwrap()
}
fn with_cookie(mut req: Request<Body>, cookie: &str) -> Request<Body> {
    req.headers_mut()
        .insert(header::COOKIE, cookie.parse().unwrap());
    req
}
fn cookie_of(res: &axum::response::Response) -> String {
    let set = res
        .headers()
        .get(header::SET_COOKIE)
        .expect("a session cookie")
        .to_str()
        .unwrap();
    set.split(';').next().unwrap().to_owned()
}
async fn text(res: axum::response::Response) -> String {
    String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap()
}

/// MTGJSON's list answer: one entry per (fileName, name, code, released, kind).
fn list(entries: &[(&str, &str, &str, &str, &str)]) -> Value {
    json!({
        "data": entries.iter().map(|(file, name, code, released, kind)| json!({
            "code": code,
            "fileName": file,
            "name": name,
            "releaseDate": released,
            "type": kind,
        }))
        .collect::<Vec<_>>()
    })
}

/// A deck file's answer: its name and type, with the three boards.
fn deck_file(name: &str, kind: &str, commander: &Value, main: &Value, side: &Value) -> Value {
    json!({
        "data": {
            "name": name,
            "code": "TRC",
            "type": kind,
            "releaseDate": "2026-11-13",
            "commander": commander,
            "mainBoard": main,
            "sideBoard": side,
            "displayCommander": [],
            "tokens": [],
        }
    })
}

/// One card of a board, with or without a Scryfall id.
fn precon_card(count: u32, name: &str, set: &str, number: &str, id: Option<&str>) -> Value {
    let mut v = json!({ "count": count, "name": name, "setCode": set, "number": number });
    if let Some(id) = id {
        v["identifiers"] = json!({ "scryfallId": id });
    }
    v
}

/// A printing as Scryfall answers it, with just what a deck reads of it.
fn scryfall_card(id: &str, name: &str, set: &str, number: &str) -> Value {
    json!({
        "id": id,
        "oracle_id": format!("oracle-{id}"),
        "name": name,
        "set": set,
        "collector_number": number,
        "layout": "normal",
        "type_line": "Card",
    })
}

#[tokio::test]
async fn the_list_answers_newest_release_first_then_by_name() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[
                ("zeta", "Zeta thing", "TRC", "2026-01-05", "Commander Deck"),
                (
                    "alpha",
                    "Alpha thing",
                    "Sld",
                    "2026-06-01",
                    "Planechase Deck",
                ),
                ("mid", "Mid thing", "Sld", "2026-06-01", "Planechase Deck"),
            ]),
        )
        .await;
    let cookie = instance.sign_in().await;
    let res = instance.send(get("/api/precons", Some(&cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    let files: Vec<&str> = body
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["file"].as_str().unwrap())
        .collect();
    // Newest release first, then by name: the two of the same day come by name.
    assert_eq!(files, ["alpha", "mid", "zeta"]);
    let first = &body[0];
    assert_eq!(first["file"], "alpha");
    assert_eq!(first["name"], "Alpha thing");
    assert_eq!(first["code"], "Sld");
    assert_eq!(first["released"], "2026-06-01");
    assert_eq!(first["kind"], "Planechase Deck");
}

#[tokio::test]
async fn an_older_kept_list_stands_in_when_mtgjson_is_away() {
    // A list kept past its day: while MTGJSON cannot be reached, the older answer still answers.
    let instance = Instance::new().await;
    sqlx::query(
        "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('mtgjson', ?, ?, 1, ?)",
    )
    .bind(cache_key("GET", DECKLIST, None))
    .bind(list(&[("old", "Old thing", "TRC", "2026-01-05", "Commander Deck")]).to_string())
    .bind(time::now() - 5)
    .execute(&instance.state.db)
    .await
    .unwrap();
    let cookie = instance.sign_in().await;
    let res = instance.send(get("/api/precons", Some(&cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body[0]["file"], "old");
}

#[tokio::test]
async fn making_a_deck_places_each_board_and_joins_the_same_printing() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[(
                "WeAreTheBorg_TRC",
                "We Are the Borg",
                "TRC",
                "2026-11-13",
                "Commander Deck",
            )]),
        )
        .await;
    instance
        .seed_get(
            "mtgjson",
            &deck_url("WeAreTheBorg_TRC"),
            &deck_file(
                "We Are the Borg",
                "Commander Deck",
                &json!([precon_card(1, "Ur-Dragon", "TRC", "1", Some("lead"))]),
                &json!([
                    precon_card(2, "Sol Ring", "TRC", "45", Some("sol")),
                    // The same printing again on the board: its copies join.
                    precon_card(1, "Sol Ring", "TRC", "45", Some("sol")),
                    precon_card(4, "Lightning Bolt", "TRC", "154", Some("bolt")),
                ]),
                &json!([precon_card(1, "Swamp", "TRC", "260", Some("swamp"))]),
            ),
        )
        .await;
    instance
        .seed_collection(
            &["lead", "sol", "bolt", "swamp"],
            &[
                scryfall_card("lead", "Ur-Dragon", "TRC", "1"),
                scryfall_card("sol", "Sol Ring", "TRC", "45"),
                scryfall_card("bolt", "Lightning Bolt", "TRC", "154"),
                scryfall_card("swamp", "Swamp", "TRC", "260"),
            ],
        )
        .await;
    let cookie = instance.sign_in().await;
    let (status, body) = instance.make(&cookie, "WeAreTheBorg_TRC").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "We Are the Borg");
    assert_eq!(body["format"], "commander");
    assert_eq!(body["author"], "admin");
    assert_eq!(body["misses"], json!([]));
    let id = body["id"].as_i64().unwrap();
    assert_eq!(
        instance.deck_rows(id).await,
        vec![
            ("commander".to_owned(), "lead".to_owned(), 1),
            ("main".to_owned(), "sol".to_owned(), 3),
            ("main".to_owned(), "bolt".to_owned(), 4),
            ("side".to_owned(), "swamp".to_owned(), 1),
        ]
    );
}

#[tokio::test]
async fn a_card_with_no_id_or_an_unknown_one_becomes_a_miss_of_the_deck() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[("f", "Miss test", "TRC", "2026-11-13", "Commander Deck")]),
        )
        .await;
    instance
        .seed_get(
            "mtgjson",
            &deck_url("f"),
            &deck_file(
                "Miss test",
                "Commander Deck",
                &json!([precon_card(1, "Ur-Dragon", "TRC", "1", Some("lead"))]),
                &json!([
                    precon_card(2, "Sol Ring", "TRC", "45", None),
                    precon_card(1, "Counterspell", "TRC", "9", Some("ghost")),
                ]),
                &json!([]),
            ),
        )
        .await;
    // Scryfall answers only the card it knows: the ghost id is asked for and not answered.
    instance
        .seed_collection(
            &["lead", "ghost"],
            &[scryfall_card("lead", "Ur-Dragon", "TRC", "1")],
        )
        .await;
    let cookie = instance.sign_in().await;
    let (status, body) = instance.make(&cookie, "f").await;
    assert_eq!(status, StatusCode::OK);
    let misses = body["misses"].as_array().unwrap();
    assert_eq!(misses.len(), 2);
    assert_eq!(misses[0]["line"], "2 Sol Ring (TRC) 45");
    assert_eq!(misses[0]["reason"], "No printing TRC 45");
    assert_eq!(misses[1]["line"], "1 Counterspell (TRC) 9");
    assert_eq!(misses[1]["reason"], "No printing TRC 9");
    // The cards that joined stay on their boards.
    let id = body["id"].as_i64().unwrap();
    assert_eq!(
        instance.deck_rows(id).await,
        vec![("commander".to_owned(), "lead".to_owned(), 1)]
    );
}

#[tokio::test]
async fn the_format_is_none_without_a_commander_card() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[("plain", "Plain thing", "TRC", "2026-11-13", "Boxed Deck")]),
        )
        .await;
    instance
        .seed_get(
            "mtgjson",
            &deck_url("plain"),
            &deck_file(
                "Plain thing",
                "Boxed Deck",
                &json!([]),
                &json!([precon_card(1, "Lightning Bolt", "TRC", "154", Some("bolt"))]),
                &json!([]),
            ),
        )
        .await;
    instance
        .seed_collection(
            &["bolt"],
            &[scryfall_card("bolt", "Lightning Bolt", "TRC", "154")],
        )
        .await;
    let cookie = instance.sign_in().await;
    let (status, body) = instance.make(&cookie, "plain").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.get("format"), Some(&Value::Null));
}

#[tokio::test]
async fn the_deck_is_made_for_the_signed_in_user() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[("f", "Owner test", "TRC", "2026-11-13", "Commander Deck")]),
        )
        .await;
    instance
        .seed_get(
            "mtgjson",
            &deck_url("f"),
            &deck_file(
                "Owner test",
                "Commander Deck",
                &json!([]),
                &json!([precon_card(1, "Lightning Bolt", "TRC", "154", Some("bolt"))]),
                &json!([]),
            ),
        )
        .await;
    instance
        .seed_collection(
            &["bolt"],
            &[scryfall_card("bolt", "Lightning Bolt", "TRC", "154")],
        )
        .await;
    let cookie = instance.sign_in().await;
    let (status, body) = instance.make(&cookie, "f").await;
    assert_eq!(status, StatusCode::OK);
    // The author is nothing stored: the owner is the author.
    assert_eq!(body["author"], "admin");
    let (user, author): (i64, Option<String>) =
        sqlx::query_as("SELECT user_id, author FROM decks WHERE id = ?")
            .bind(body["id"].as_i64().unwrap())
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(user, 1);
    assert_eq!(author, None);
}

#[tokio::test]
async fn a_file_that_is_not_in_the_list_answers_not_found_and_fetches_nothing_more() {
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[("real", "Real thing", "TRC", "2026-11-13", "Commander Deck")]),
        )
        .await;
    let cookie = instance.sign_in().await;
    // A name that is not on the list, a way out of it, and an address: each is refused before
    // anything else is fetched.
    for file in ["Not A File", "../x", "https://example.com/x"] {
        let (status, _) = instance.make(&cookie, file).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{file}");
    }
    // Nothing was asked of MTGJSON or Scryfall beyond the kept list, and no deck was made.
    assert_eq!(
        instance.cached_keys("mtgjson").await,
        vec![cache_key("GET", DECKLIST, None)]
    );
    assert_eq!(instance.cached_keys("scryfall").await.len(), 0);
    assert_eq!(instance.deck_count().await, 0);
}

#[tokio::test]
async fn when_scryfall_is_away_no_deck_is_made() {
    // The list and the deck file are kept, but Scryfall cannot answer the ids: the failure comes
    // before anything is written.
    let instance = Instance::new().await;
    instance
        .seed_get(
            "mtgjson",
            DECKLIST,
            &list(&[("f", "Away test", "TRC", "2026-11-13", "Commander Deck")]),
        )
        .await;
    instance
        .seed_get(
            "mtgjson",
            &deck_url("f"),
            &deck_file(
                "Away test",
                "Commander Deck",
                &json!([]),
                &json!([precon_card(1, "Lightning Bolt", "TRC", "154", Some("bolt"))]),
                &json!([]),
            ),
        )
        .await;
    let cookie = instance.sign_in().await;
    let (status, _) = instance.make(&cookie, "f").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(instance.deck_count().await, 0);
}

#[tokio::test]
async fn signed_out_requests_are_refused() {
    let instance = Instance::new().await;
    let res = instance.send(get("/api/precons", None)).await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let res = instance
        .send(write(Method::POST, "/api/precons", r#"{"file":"f"}"#))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}
