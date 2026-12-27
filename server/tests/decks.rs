//! The tokens and emblems the cards on a deck answer as needed: every printing Scryfall links by
//! oracle id joined, the two Wurms apart, an emblem in and a dungeon and a helper out, the making
//! cards named once in deck order, and no second ask of Scryfall. No test reaches Scryfall: its
//! answers stand in the outside cache under the keys the handlers fetch with.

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
use tempfile::TempDir;
use tower::ServiceExt;

const COLLECTION: &str = "https://api.scryfall.com/cards/collection";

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
    /// A signed in user of this name, with their own password already set.
    async fn member(&self, admin: &str, username: &str, password: &str) -> String {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/users",
                    &format!(r#"{{"username":"{username}"}}"#),
                ),
                admin,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        let body: Value = serde_json::from_str(&text(res).await).unwrap();
        let otp = body["one_time_password"].as_str().unwrap().to_owned();
        let otp_cookie = self.sign_in_as(username, &otp).await;
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/auth/password",
                    &format!(r#"{{"new":"{password}"}}"#),
                ),
                &otp_cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }
    async fn sign_in_as(&self, username: &str, password: &str) -> String {
        let body = format!(r#"{{"username":"{username}","password":"{password}"}}"#);
        let res = self
            .send(write(Method::POST, "/api/auth/sign-in", &body))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }
    /// Makes a deck for the signed-in user; returns its id.
    async fn new_deck(&self, cookie: &str, name: &str, format: Option<&str>) -> i64 {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/decks",
                    &json!({ "name": name, "format": format }).to_string(),
                ),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
    }
    /// Puts one card, whole, in the cards table, as a kept printing sits in it.
    async fn seed_card(&self, data: &Value) {
        sqlx::query(
            "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES (?, ?, ?, ?, 1)",
        )
        .bind(data["id"].as_str().unwrap())
        .bind(data.get("oracle_id").and_then(Value::as_str))
        .bind(data["name"].as_str().unwrap())
        .bind(data.to_string())
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// Puts one kept card on a deck's board, at its place.
    async fn put_card(&self, deck: i64, board: &str, card_id: &str, position: i64) {
        sqlx::query(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
             VALUES (?, ?, 1, ?, ?)",
        )
        .bind(deck)
        .bind(board)
        .bind(card_id)
        .bind(position)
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
    /// How many answers stand in the outside cache.
    async fn cached_answers(&self) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM outside_cache")
            .fetch_one(&self.state.db)
            .await
            .unwrap()
    }
    /// Forgets every answer in the outside cache, so any ask of Scryfall after this must fail.
    async fn clear_cache(&self) {
        sqlx::query("DELETE FROM outside_cache")
            .execute(&self.state.db)
            .await
            .unwrap();
    }
}

fn write(method: Method, path: &str, json_body: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header(CSRF_HEADER, "1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json_body.to_owned()))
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

/// One part of a card's `all_parts`: a token, an emblem, or something else the card links.
fn part(id: &str, name: &str, component: &str, type_line: &str) -> Value {
    json!({ "name": name, "component": component, "type_line": type_line, "id": id })
}

/// A kept card on a board, with the parts its `all_parts` links.
fn maker(id: &str, name: &str, parts: &[Value]) -> Value {
    json!({
        "id": id,
        "oracle_id": format!("oracle-{id}"),
        "name": name,
        "type_line": "Card",
        "all_parts": parts,
    })
}

/// A token or emblem Scryfall answers for: whole, as the collection endpoint sends it.
fn piece(
    id: &str,
    oracle: &str,
    name: &str,
    type_line: &str,
    text: &str,
    power: Option<&str>,
) -> Value {
    json!({
        "id": id,
        "oracle_id": oracle,
        "name": name,
        "type_line": type_line,
        "oracle_text": text,
        "layout": "token",
        "power": power,
        "toughness": power,
        "image_uris": { "normal": format!("https://cards.scryfall.io/{id}.jpg") },
    })
}

/// The fixture's three cards, on the three boards: Wurmcoil Engine on the commander links the
/// first Treasure printing, the two Wurms, a dungeon and The Monarch; the main and side cards
/// link a second Treasure printing, the same card as the first, and an emblem.
async fn seed_decks(instance: &Instance, deck: i64) {
    instance
        .seed_card(&maker(
            "wurmcoil",
            "Wurmcoil Engine",
            &[
                part(
                    "wurmcoil",
                    "Wurmcoil Engine",
                    "core",
                    "Legendary Artifact Creature - Wurm",
                ),
                part(
                    "treasure-a",
                    "Treasure",
                    "token",
                    "Token Artifact - Treasure",
                ),
                part(
                    "wurm-death",
                    "Deathtouch Wurm",
                    "token",
                    "Token Creature - Wurm",
                ),
                part(
                    "wurm-life",
                    "Lifelink Wurm",
                    "token",
                    "Token Creature - Wurm",
                ),
                part("dungeon-1", "Undercity", "expand", "Dungeon"),
                part("monarch", "The Monarch", "sample", "Card"),
            ],
        ))
        .await;
    instance
        .seed_card(&maker(
            "procession",
            "Anointed Procession",
            &[
                part("procession", "Anointed Procession", "core", "Enchantment"),
                part(
                    "treasure-b",
                    "Treasure",
                    "token",
                    "Token Artifact - Treasure",
                ),
            ],
        ))
        .await;
    instance
        .seed_card(&maker(
            "dualcaster",
            "Dualcaster Mage",
            &[
                part(
                    "dualcaster",
                    "Dualcaster Mage",
                    "core",
                    "Legendary Creature - Human Wizard",
                ),
                part(
                    "emblem-1",
                    "Emblem of the Image",
                    "combo_piece",
                    "Emblem - Strategy",
                ),
            ],
        ))
        .await;
    instance.put_card(deck, "commander", "wurmcoil", 0).await;
    instance.put_card(deck, "main", "procession", 0).await;
    instance.put_card(deck, "side", "dualcaster", 0).await;
}

/// The fixture deck with its cards and the tokens they link, not kept, so the first call asks
/// Scryfall and the second must not.
async fn fixture() -> (Instance, String, i64) {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Wurms", Some("commander")).await;
    seed_decks(&instance, deck).await;
    // Exactly the ids the handler asks for, in the order it asks: the first card's parts in the
    // order it links them, then the main card's, then the side card's.
    instance
        .seed_collection(
            &["treasure-a", "wurm-death", "wurm-life", "treasure-b", "emblem-1"],
            &[
                piece(
                    "treasure-a",
                    "oracle-treasure",
                    "Treasure",
                    "Token Artifact - Treasure",
                    "Sacrifice this artifact: Add one mana of any color.",
                    None,
                ),
                piece(
                    "wurm-death",
                    "oracle-wurm-death",
                    "Deathtouch Wurm",
                    "Token Creature - Wurm",
                    "Deathtouch (Anything that deals damage to a creature is lethal.)",
                    Some("6"),
                ),
                piece(
                    "wurm-life",
                    "oracle-wurm-life",
                    "Lifelink Wurm",
                    "Token Creature - Wurm",
                    "Lifelink (Damage dealt by this source also gains its controller that much life.)",
                    Some("6"),
                ),
                piece(
                    "treasure-b",
                    "oracle-treasure",
                    "Treasure",
                    "Token Artifact - Treasure",
                    "Sacrifice this artifact: Add one mana of any color.",
                    None,
                ),
                piece(
                    "emblem-1",
                    "oracle-emblem",
                    "Emblem of the Image",
                    "Emblem - Strategy",
                    "",
                    None,
                ),
            ],
        )
        .await;
    (instance, admin, deck)
}

#[tokio::test]
async fn needed_tokens_join_printings_by_oracle_id_and_keep_the_two_wurms_apart() {
    let (instance, admin, deck) = fixture().await;
    let res = instance
        .send(with_cookie(
            get(&format!("/api/decks/{deck}/needed-tokens"), Some(&admin)),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    let tokens = body.as_array().unwrap();
    // The dungeon, The Monarch and each card itself are out; the entries are sorted by name.
    // The four Treasure printings are one entry, the two Wurms are two.
    let names: Vec<&str> = tokens
        .iter()
        .map(|t| t["card"]["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "Deathtouch Wurm",
            "Emblem of the Image",
            "Lifelink Wurm",
            "Treasure"
        ]
    );
    for t in tokens {
        let card = &t["card"];
        assert_eq!(
            card["image"],
            json!(format!(
                "/img/scryfall/{}.jpg",
                card["id"].as_str().unwrap()
            )),
            "the exact printing's picture"
        );
    }
    // The two Wurms: one printing each, whole, with their power, toughness and rules text apart.
    for (name, text) in [
        ("Deathtouch Wurm", "Deathtouch"),
        ("Lifelink Wurm", "Lifelink"),
    ] {
        let t = tokens.iter().find(|t| t["card"]["name"] == name).unwrap();
        assert!(t["card"]["oracle_text"].as_str().unwrap().starts_with(text));
        assert_eq!(t["card"]["power"], json!("6"));
        assert_eq!(t["card"]["toughness"], json!("6"));
        assert_eq!(t["from"], json!(["Wurmcoil Engine"]));
    }
    // The Treasure entry is the printing the first card in deck order links, and both making
    // cards are named once, in deck order: commander, then main, then side.
    let treasure = tokens.last().unwrap();
    assert_eq!(treasure["card"]["id"], json!("treasure-a"));
    assert_eq!(
        treasure["from"],
        json!(["Wurmcoil Engine", "Anointed Procession"])
    );
    // The emblem is in, linked by the side card alone.
    let emblem = &tokens[1];
    assert_eq!(emblem["from"], json!(["Dualcaster Mage"]));
    assert_eq!(emblem["card"]["type_line"], json!("Emblem - Strategy"));
}

#[tokio::test]
async fn a_second_call_asks_scryfall_nothing() {
    let (instance, admin, deck) = fixture().await;
    let path = format!("/api/decks/{deck}/needed-tokens");
    let first = instance
        .send(with_cookie(get(&path, Some(&admin)), &admin))
        .await;
    assert_eq!(first.status(), StatusCode::OK);
    let said = text(first).await;
    // The first call kept every token. Every cache answer now gone, a second call that asks
    // Scryfall would fail; it reads the kept cards instead.
    instance.clear_cache().await;
    let second = instance
        .send(with_cookie(get(&path, Some(&admin)), &admin))
        .await;
    assert_eq!(second.status(), StatusCode::OK);
    assert_eq!(text(second).await, said);
}

#[tokio::test]
async fn a_deck_that_makes_nothing_answers_empty_and_asks_nothing() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Quiet", Some("commander")).await;
    let res = instance
        .send(with_cookie(
            get(&format!("/api/decks/{deck}/needed-tokens"), Some(&admin)),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(text(res).await, "[]");
    // Nothing was asked and nothing stored: the cache stands as empty.
    assert_eq!(instance.cached_answers().await, 0);
}

#[tokio::test]
async fn any_signed_in_user_reads_any_deck_and_an_unknown_id_is_not_found() {
    let (instance, admin, deck) = fixture().await;
    // Somebody else's deck answers, with its tokens just the same.
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let res = instance
        .send(with_cookie(
            get(&format!("/api/decks/{deck}/needed-tokens"), Some(&gus)),
            &gus,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let theirs: Value = serde_json::from_str(&text(res).await).unwrap();
    // The deck's own reading gives the same answer, card for card.
    let mine = instance
        .send(with_cookie(
            get(&format!("/api/decks/{deck}/needed-tokens"), Some(&admin)),
            &admin,
        ))
        .await;
    let own_text = text(mine).await;
    let own: Value = serde_json::from_str(&own_text).unwrap();
    assert_eq!(own, theirs);
    // An id that does not exist is not found, for either of them.
    for cookie in [&admin, &gus] {
        let res = instance
            .send(with_cookie(
                get("/api/decks/999999/needed-tokens", Some(cookie)),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }
    // The deck is unchanged: its rows are exactly the three cards each board holds.
    let rows: Vec<(String, String)> = sqlx::query_as::<_, (String, String)>(
        "SELECT board, scryfall_id FROM deck_cards WHERE deck_id = ? ORDER BY board, position",
    )
    .bind(deck)
    .fetch_all(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![
            ("commander".to_owned(), "wurmcoil".to_owned()),
            ("main".to_owned(), "procession".to_owned()),
            ("side".to_owned(), "dualcaster".to_owned()),
        ]
    );
}

#[tokio::test]
async fn a_deck_sent_under_a_key_answers_once_and_another_users_key_makes_their_own() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    // A deck made offline goes under a key; sending the same key again answers the deck the
    // first send made, and leaves one deck.
    let body = json!({ "name": "Offline deck", "format": null, "made_key": 7 }).to_string();
    let first = instance
        .send(with_cookie(
            write(Method::POST, "/api/decks", &body),
            &admin,
        ))
        .await;
    assert_eq!(first.status(), StatusCode::OK);
    let first_id = serde_json::from_str::<Value>(&text(first).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    let second = instance
        .send(with_cookie(
            write(Method::POST, "/api/decks", &body),
            &admin,
        ))
        .await;
    assert_eq!(second.status(), StatusCode::OK);
    let second_id = serde_json::from_str::<Value>(&text(second).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    assert_eq!(first_id, second_id);
    // Another user's same key makes their own deck, never the first one's.
    let theirs = instance
        .send(with_cookie(write(Method::POST, "/api/decks", &body), &gus))
        .await;
    assert_eq!(theirs.status(), StatusCode::OK);
    let their_id = serde_json::from_str::<Value>(&text(theirs).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    assert_ne!(first_id, their_id);
    let decks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM decks")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(decks, 2);
}

/// A printing as Scryfall answers a name lookup with: a regular booster printing from a main set,
/// so the default picture is taken without another ask of the search endpoint.
fn printing(id: &str, oracle: &str, name: &str, set: &str, number: &str) -> Value {
    json!({
        "id": id,
        "oracle_id": oracle,
        "name": name,
        "set": set,
        "collector_number": number,
        "layout": "normal",
        "type_line": "Card",
        "booster": true,
        "border_color": "black",
        "set_type": "expansion",
        "games": ["paper"],
    })
}

/// Puts one card in the cards table with a given `fetched_at`, as a kept printing sits in it.
async fn seed_card_at(instance: &Instance, data: &Value, fetched_at: i64) {
    sqlx::query(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(data["id"].as_str().unwrap())
    .bind(data.get("oracle_id").and_then(Value::as_str))
    .bind(data["name"].as_str().unwrap())
    .bind(data.to_string())
    .bind(fetched_at)
    .execute(&instance.state.db)
    .await
    .unwrap();
}

/// Stands a Scryfall collection answer in the cache for exactly these identifiers, in this order,
/// the body the handler sends.
async fn seed_identifiers(instance: &Instance, identifiers: Value, cards: &[Value]) {
    let body = json!({ "identifiers": identifiers });
    sqlx::query(
        "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
    )
    .bind(cache_key("POST", COLLECTION, Some(&body)))
    .bind(json!({ "object": "list", "data": cards }).to_string())
    .bind(time::now() + 3600)
    .execute(&instance.state.db)
    .await
    .unwrap();
}

/// Puts `n` different cards, each of its own oracle id, on one board of the deck: the deck then
/// holds `n` different cards.
async fn seed_distinct_rows(instance: &Instance, deck: i64, n: usize) {
    let card_values: Vec<String> = (0..n)
        .map(|i| {
            format!(
                "('card-{i}', 'oracle-{i}', 'Card {i}', '{{\"layout\":\"normal\",\"type_line\":\"Card\"}}', 1)"
            )
        })
        .collect();
    let row_values: Vec<String> = (0..n)
        .map(|i| format!("({deck}, 'main', 1, 'card-{i}', NULL, {i})"))
        .collect();
    // The values are indices this test controls, not anything from outside.
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES {}",
        card_values.join(",")
    )))
    .execute(&instance.state.db)
    .await
    .unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, category, position) VALUES {}",
        row_values.join(",")
    )))
    .execute(&instance.state.db)
    .await
    .unwrap();
}

/// Pastes a list into the deck and answers the status and the body.
async fn import_list(
    instance: &Instance,
    cookie: &str,
    deck: i64,
    list: &str,
) -> (StatusCode, Value) {
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                &format!("/api/decks/{deck}/import"),
                &json!({ "text": list }).to_string(),
            ),
            cookie,
        ))
        .await;
    let status = res.status();
    (status, serde_json::from_str(&text(res).await).unwrap())
}

#[tokio::test]
async fn pasting_the_same_card_with_two_set_codes_gives_one_row() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Sol Rings", None).await;
    // Both lines are looked up by the name alone, so both take a Sol Ring; the two printings are
    // one card and their copies join on the one row.
    seed_identifiers(
        &instance,
        json!([{ "name": "Sol Ring" }, { "name": "Sol Ring" }]),
        &[
            printing("sol-c19", "oracle-sol", "Sol Ring", "c19", "221"),
            printing("sol-sta", "oracle-sol", "Sol Ring", "sta", "1"),
        ],
    )
    .await;
    let (status, body) = import_list(
        &instance,
        &admin,
        deck,
        "Deck\n1 Sol Ring (C19) 221\n1 Sol Ring (STA) 1\n",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cards = body["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 1, "the two lines are one card: {body}");
    assert_eq!(cards[0]["quantity"], json!(2));
    assert_eq!(cards[0]["board"], json!("main"));
    assert_eq!(cards[0]["card"]["id"], json!("sol-c19"));
    assert_eq!(body["misses"], json!([]));
}

#[tokio::test]
async fn pasting_a_name_that_exists_nowhere_with_a_good_set_and_number_finds_the_card() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Ghost", None).await;
    // The name finds nothing, so the set and the number are tried and find the printing.
    seed_identifiers(&instance, json!([{ "name": "Not A Real Card" }]), &[]).await;
    seed_identifiers(
        &instance,
        json!([{ "set": "c19", "collector_number": "221" }]),
        &[printing(
            "found-card",
            "oracle-found",
            "Sol Ring",
            "c19",
            "221",
        )],
    )
    .await;
    let (status, body) = import_list(
        &instance,
        &admin,
        deck,
        "Deck\n1 Not A Real Card (C19) 221\n",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cards = body["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 1, "{body}");
    assert_eq!(cards[0]["card"]["id"], json!("found-card"));
    assert_eq!(body["misses"], json!([]));
}

#[tokio::test]
async fn a_pasted_list_places_its_cards_on_their_boards_and_keeps_its_misses() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Boards", None).await;
    seed_identifiers(
        &instance,
        json!([
            { "name": "Krenko, Mob Boss" },
            { "name": "Sol Ring" },
            { "name": "Ghost Card" },
            { "name": "Pyroblast" }
        ]),
        &[
            printing("krenko", "oracle-krenko", "Krenko, Mob Boss", "c19", "222"),
            printing("sol-ring", "oracle-sol", "Sol Ring", "c19", "221"),
            printing("pyroblast", "oracle-pyro", "Pyroblast", "sta", "154"),
        ],
    )
    .await;
    // The ghost card's name finds nothing and its set and number find nothing either.
    seed_identifiers(
        &instance,
        json!([{ "set": "c19", "collector_number": "999" }]),
        &[],
    )
    .await;
    let (status, body) = import_list(
        &instance,
        &admin,
        deck,
        "Commander\n1 Krenko, Mob Boss\n\nDeck\n1 Sol Ring\n1 Ghost Card (C19) 999\n\n//Sideboard\n1 Pyroblast\n",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cards = body["cards"].as_array().unwrap();
    let placed: Vec<(&str, &str)> = cards
        .iter()
        .map(|c| {
            (
                c["board"].as_str().unwrap(),
                c["card"]["id"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        placed,
        vec![
            ("commander", "krenko"),
            ("main", "sol-ring"),
            ("side", "pyroblast")
        ]
    );
    let misses = body["misses"].as_array().unwrap();
    assert_eq!(misses.len(), 1, "{body}");
    assert_eq!(misses[0]["line"], json!("1 Ghost Card (C19) 999"));
    assert_eq!(misses[0]["reason"], json!("No printing C19 999"));
}

#[tokio::test]
async fn add_tokens_takes_two_tokens_with_one_name_an_emblem_and_no_monarch() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Wurms", Some("commander")).await;
    // One card that makes two different tokens sharing a name, an emblem, The Monarch and a
    // dungeon; only the tokens and the emblem are added, told apart by oracle id.
    instance
        .seed_card(&maker(
            "test-wurm",
            "Test Wurm",
            &[
                part(
                    "test-wurm",
                    "Test Wurm",
                    "core",
                    "Legendary Creature - Wurm",
                ),
                part("token-a", "Wurm", "token", "Token Creature - Wurm"),
                part("token-b", "Wurm", "token", "Token Creature - Wurm"),
                part(
                    "emblem-1",
                    "Emblem of X",
                    "combo_piece",
                    "Emblem - Strategy",
                ),
                part("monarch", "The Monarch", "sample", "Card"),
                part("dungeon-1", "Undercity", "expand", "Dungeon"),
            ],
        ))
        .await;
    instance.put_card(deck, "commander", "test-wurm", 0).await;
    instance
        .seed_collection(
            &["token-a", "token-b", "emblem-1"],
            &[
                piece(
                    "token-a",
                    "oracle-a",
                    "Wurm",
                    "Token Creature - Wurm",
                    "Trample",
                    Some("6"),
                ),
                piece(
                    "token-b",
                    "oracle-b",
                    "Wurm",
                    "Token Creature - Wurm",
                    "Vigilance",
                    Some("6"),
                ),
                piece(
                    "emblem-1",
                    "oracle-e",
                    "Emblem of X",
                    "Emblem - Strategy",
                    "",
                    None,
                ),
            ],
        )
        .await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/tokens"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let board: Vec<(String, String)> = sqlx::query_as(
        "SELECT dc.scryfall_id, c.name FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
         WHERE dc.deck_id = ? AND dc.board = 'tokens' ORDER BY dc.position",
    )
    .bind(deck)
    .fetch_all(&instance.state.db)
    .await
    .unwrap();
    // The two Wurms share a name but are two tokens (different oracle ids); the emblem is in; The
    // Monarch and the dungeon are out.
    let ids: Vec<&str> = board.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["token-a", "token-b", "emblem-1"]);
    let names: Vec<&str> = board.iter().map(|(_, n)| n.as_str()).collect();
    assert_eq!(names, ["Wurm", "Wurm", "Emblem of X"]);
}

#[tokio::test]
async fn where_a_card_is_used_answers_the_decks_and_boards_that_hold_it() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Used", Some("commander")).await;
    instance
        .seed_card(&printing(
            "sol-ring",
            "abcdef1234567890",
            "Sol Ring",
            "c19",
            "221",
        ))
        .await;
    instance
        .seed_card(&printing(
            "sol-b",
            "abcdef1234567890",
            "Sol Ring",
            "sta",
            "1",
        ))
        .await;
    instance.put_card(deck, "main", "sol-ring", 0).await;
    instance.put_card(deck, "side", "sol-b", 0).await;
    let res = instance
        .send(with_cookie(
            get("/api/cards/abcdef1234567890/usage", Some(&admin)),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    // Both printings of the one card are found, on the board each sits.
    let decks = body["decks"].as_array().unwrap();
    let held: Vec<(&str, i64)> = decks
        .iter()
        .map(|d| {
            (
                d["board"].as_str().unwrap(),
                d["quantity"].as_i64().unwrap(),
            )
        })
        .collect();
    assert_eq!(held, vec![("main", 1), ("side", 1)]);
    assert_eq!(body["prints"], json!([]));
}

#[tokio::test]
async fn refresh_changes_the_pictures_and_joins_the_rows() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Old pictures", None).await;
    // Two printings of one card on the main board, a deck that remembers its pictures, and fresh
    // card data so the price pass has nothing due.
    let fresh = time::now();
    for (id, pos) in [("sol-a", 0), ("sol-b", 1)] {
        seed_card_at(
            &instance,
            &printing(id, "oracle-sol", "Sol Ring", "c19", "221"),
            fresh,
        )
        .await;
        instance.put_card(deck, "main", id, pos).await;
    }
    sqlx::query("UPDATE decks SET old_pictures = 1 WHERE id = ?")
        .bind(deck)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The name lookup answers with the default printing for both rows.
    let default = printing("sol-default", "oracle-sol", "Sol Ring", "sta", "1");
    seed_identifiers(
        &instance,
        json!([{ "name": "Sol Ring" }, { "name": "Sol Ring" }]),
        &[default.clone(), default],
    )
    .await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/refresh"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    // Both rows took the default printing and are now one card on one board: one row, the copies
    // together.
    let cards = body["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 1, "{body}");
    assert_eq!(cards[0]["card"]["id"], json!("sol-default"));
    assert_eq!(cards[0]["quantity"], json!(2));
    let old_pictures: i64 = sqlx::query_scalar("SELECT old_pictures FROM decks WHERE id = ?")
        .bind(deck)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(old_pictures, 0);
}

#[tokio::test]
async fn refresh_does_not_answer_a_week_old_card_from_the_kept_store_answer() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Old prices", None).await;
    // A card whose data is a week old, and the store holding an older answer for it under the key
    // the refresh would read.
    seed_card_at(
        &instance,
        &json!({
            "id": "sol-ring", "oracle_id": "oracle-sol", "name": "Sol Ring",
            "layout": "normal", "type_line": "Card", "prices": { "usd": "1.00" }
        }),
        time::now() - 8 * 24 * 60 * 60,
    )
    .await;
    instance.put_card(deck, "main", "sol-ring", 0).await;
    let old_answer = json!({
        "object": "list",
        "data": [{
            "id": "sol-ring", "oracle_id": "oracle-sol", "name": "Sol Ring",
            "layout": "normal", "type_line": "Card", "prices": { "usd": "9.99" }
        }]
    });
    sqlx::query(
        "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
    )
    .bind(cache_key(
        "POST",
        COLLECTION,
        Some(&json!({ "identifiers": [{ "id": "sol-ring" }] })),
    ))
    .bind(old_answer.to_string())
    .bind(time::now() + 3600)
    .execute(&instance.state.db)
    .await
    .unwrap();
    // The refresh goes round the store: it does not take the kept answer, so the card keeps its own
    // data rather than the store's older one saved as new.
    let _ = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/refresh"), "{}"),
            &admin,
        ))
        .await;
    let price: Option<String> = sqlx::query_scalar(
        "SELECT json_extract(data, '$.prices.usd') FROM cards WHERE scryfall_id = 'sol-ring'",
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(
        price.as_deref(),
        Some("1.00"),
        "the kept store answer was used"
    );
}

#[tokio::test]
async fn refresh_answers_204_when_nothing_is_due() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Nothing due", None).await;
    // A deck that does not remember its pictures and card data that is not a week old.
    seed_card_at(
        &instance,
        &printing("sol-ring", "oracle-sol", "Sol Ring", "c19", "221"),
        time::now(),
    )
    .await;
    instance.put_card(deck, "main", "sol-ring", 0).await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/refresh"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn refresh_refuses_another_users_deck() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Mine", None).await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/refresh"), "{}"),
            &gus,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn refresh_leaves_the_time_of_change_and_the_author_alone() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Timed", None).await;
    seed_card_at(
        &instance,
        &printing("sol-ring", "oracle-sol", "Sol Ring", "c19", "221"),
        time::now(),
    )
    .await;
    instance.put_card(deck, "main", "sol-ring", 0).await;
    sqlx::query(
        "UPDATE decks SET old_pictures = 1, author = 'alpha', updated_at = 111 WHERE id = ?",
    )
    .bind(deck)
    .execute(&instance.state.db)
    .await
    .unwrap();
    // The name lookup answers with the same printing, so nothing about the card changes, but the
    // deck is marked as no longer remembering its pictures.
    seed_identifiers(
        &instance,
        json!([{ "name": "Sol Ring" }]),
        &[printing("sol-ring", "oracle-sol", "Sol Ring", "c19", "221")],
    )
    .await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/decks/{deck}/refresh"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let (updated_at, author): (i64, Option<String>) =
        sqlx::query_as("SELECT updated_at, author FROM decks WHERE id = ?")
            .bind(deck)
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(updated_at, 111, "the refresh moved the deck in the list");
    assert_eq!(author.as_deref(), Some("alpha"));
}

#[tokio::test]
async fn the_limit_is_refused_whole_with_the_right_words() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Full", None).await;
    // The deck already holds 1,001 different cards, past the limit.
    seed_distinct_rows(&instance, deck, 1001).await;
    seed_identifiers(
        &instance,
        json!([{ "name": "Brand New" }]),
        &[printing(
            "brand-new",
            "oracle-brand-new",
            "Brand New",
            "sto",
            "5",
        )],
    )
    .await;
    let (status, body) = import_list(&instance, &admin, deck, "Deck\n1 Brand New\n").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body["error"],
        json!("This deck would hold 1,002 different cards, 2 too many")
    );
    // Nothing was written: the deck still holds its 1,001 cards.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM deck_cards WHERE deck_id = ?")
        .bind(deck)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(count, 1001);
}

#[tokio::test]
async fn a_deck_over_the_limit_gains_copies_but_no_other_card() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Over", None).await;
    seed_distinct_rows(&instance, deck, 1001).await;
    // A copy of a card the deck already has: the copies join, no other card is gained.
    seed_identifiers(
        &instance,
        json!([{ "name": "Card 0" }]),
        &[printing("card-0-again", "oracle-0", "Card 0", "sto", "5")],
    )
    .await;
    let (status, _body) = import_list(&instance, &admin, deck, "Deck\n1 Card 0\n").await;
    assert_eq!(status, StatusCode::OK);
    let qty: i64 = sqlx::query_scalar(
        "SELECT quantity FROM deck_cards WHERE deck_id = ? AND scryfall_id = 'card-0'",
    )
    .bind(deck)
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(qty, 2, "the copy did not join the card the deck has");
    // A different card is refused, whole.
    seed_identifiers(
        &instance,
        json!([{ "name": "Brand New" }]),
        &[printing(
            "brand-new",
            "oracle-brand-new",
            "Brand New",
            "sto",
            "5",
        )],
    )
    .await;
    let (status, body) = import_list(&instance, &admin, deck, "Deck\n1 Brand New\n").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body["error"],
        json!("This deck would hold 1,002 different cards, 2 too many")
    );
}
