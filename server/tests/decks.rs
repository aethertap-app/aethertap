//! The tokens and emblems the cards on a deck answer as needed: every printing Scryfall links by
//! oracle id joined, the two Wurms apart, an emblem in and a dungeon and a helper out, the making
//! cards named once in deck order, and no second ask of Scryfall. No test reaches Scryfall: its
//! answers stand in the outside cache under the keys the handlers fetch with.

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

const PASSWORD: &str = "correct horse battery";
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
}
impl Instance {
    /// A fresh install whose admin account has `PASSWORD`.
    async fn new() -> Self {
        let dir = TempDir::new().unwrap();
        let state = aethertap::start(dir.path()).await.unwrap();
        let hash: PasswordHash = Argon2::default()
            .hash_password(PASSWORD.as_bytes())
            .unwrap();
        sqlx::query("UPDATE users SET password_hash = ?, must_change = ? WHERE id = 1")
            .bind(hash.to_string())
            .bind(0i64)
            .execute(&state.db)
            .await
            .unwrap();
        Self { _dir: dir, state }
    }
    fn router(&self) -> Router {
        http::app(self.state.clone())
            .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 9], 4000))))
    }
    async fn send(&self, req: Request<Body>) -> axum::response::Response {
        self.router().oneshot(req).await.unwrap()
    }
    async fn sign_in(&self) -> String {
        let body = format!(r#"{{"username":"admin","password":"{PASSWORD}"}}"#);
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
    let gus = instance.member(&admin, "gus", "a fine password! 42").await;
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
    let gus = instance.member(&admin, "gus", "a fine password! 42").await;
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
