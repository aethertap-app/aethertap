//! Sharing a deck as a code and QR, and importing one: the round trip, the owner only rule, and
//! plain refusals. No test reaches Scryfall or any other service: codes are read back with the
//! server's own reader, and a code that cannot be resolved is refused before any outside call.
mod common;
use std::net::SocketAddr;

use aethertap::identity::CSRF_HEADER;
use aethertap::share;
use aethertap::{AppState, http};
use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use argon2::password_hash::phc::PasswordHash;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{self, Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

/// One printing to put in the shared cards table, with its row of a deck.
struct Seeded<'a> {
    id: &'a str,
    name: &'a str,
    set: &'a str,
    number: &'a str,
    lang: &'a str,
    board: &'a str,
    quantity: i64,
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
        self.sign_in_as("admin", &self.password).await
    }
    async fn sign_in_as(&self, username: &str, password: &str) -> String {
        let body = format!(r#"{{"username":"{username}","password":"{password}"}}"#);
        let res = self
            .send(write(Method::POST, "/api/auth/sign-in", &body))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }
    /// A signed in user of this name with their own password already set.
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
        let otp = serde_json::from_str::<Value>(&text(res).await).unwrap()["one_time_password"]
            .as_str()
            .unwrap()
            .to_owned();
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
    /// A deck of this name for the cookie's user; returns its id.
    async fn new_deck(&self, cookie: &str, name: &str) -> i64 {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/decks",
                    &json!({ "name": name }).to_string(),
                ),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
    }
    /// Puts one printing in the shared cards table and one row of a deck on it.
    async fn seed(&self, deck_id: i64, card: Seeded<'_>) {
        let Seeded {
            id,
            name,
            set,
            number,
            lang,
            board,
            quantity,
        } = card;
        let data = json!({
            "id": id,
            "oracle_id": format!("oracle-{id}"),
            "name": name,
            "set": set,
            "collector_number": number,
            "lang": lang,
            "layout": "normal",
            "type_line": if board == "tokens" { "Token" } else { "Card" },
        });
        sqlx::query(
            "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES (?, ?, ?, ?, 1)",
        )
        .bind(id)
        .bind(format!("oracle-{id}"))
        .bind(name)
        .bind(data.to_string())
        .execute(&self.state.db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, category, position)
             VALUES (?, ?, ?, ?, NULL, (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards WHERE deck_id = ? AND board = ?))",
        )
        .bind(deck_id)
        .bind(board)
        .bind(quantity)
        .bind(id)
        .bind(deck_id)
        .bind(board)
        .execute(&self.state.db)
        .await
        .unwrap();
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

/// A deck of every board with a French and a Japanese printing, as the sharer's.
async fn shared_deck(instance: &Instance) -> (String, i64) {
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Krenko thing").await;
    let res = instance
        .send(with_cookie(
            write(
                Method::PATCH,
                &format!("/api/decks/{deck}"),
                &json!({ "format": "commander" }).to_string(),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    for card in [
        Seeded {
            id: "sol-ring",
            name: "Sol Ring",
            set: "c19",
            number: "221",
            lang: "en",
            board: "commander",
            quantity: 1,
        },
        Seeded {
            id: "bolt",
            name: "Lightning Bolt",
            set: "sta",
            number: "13",
            lang: "en",
            board: "main",
            quantity: 4,
        },
        Seeded {
            id: "bolt-fr",
            name: "Lightning Bolt",
            set: "plst",
            number: "M10-232",
            lang: "fr",
            board: "side",
            quantity: 2,
        },
        Seeded {
            id: "guide-jp",
            name: "Goblin Guide",
            set: "c21",
            number: "221",
            lang: "ja",
            board: "maybe",
            quantity: 1,
        },
        Seeded {
            id: "treasure",
            name: "Treasure",
            set: "c19",
            number: "255",
            lang: "en",
            board: "tokens",
            quantity: 3,
        },
    ] {
        instance.seed(deck, card).await;
    }
    let res = instance
        .send(get(&format!("/api/decks/{deck}/share"), Some(&cookie)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    (body["code"].as_str().unwrap().to_owned(), deck)
}

#[tokio::test]
async fn the_share_code_carries_only_the_commander_and_main() {
    let instance = Instance::new().await;
    let (code, _deck) = shared_deck(&instance).await;
    assert!(code.starts_with(share::PREFIX));
    let read = share::decode(&code).unwrap();
    assert_eq!(read.name, "Krenko thing");
    assert_eq!(read.author, "admin");
    // Only the commander and main boards: the side, maybe and tokens cards are not in the code.
    assert_eq!(read.cards.len(), 2);
    let of = |b: aethertap::decklist::Board| read.cards.iter().find(|c| c.board == b).unwrap();
    assert_eq!(
        (
            of(aethertap::decklist::Board::Commander).quantity,
            of(aethertap::decklist::Board::Commander).set.as_str()
        ),
        (1, "c19")
    );
    assert_eq!(
        (
            of(aethertap::decklist::Board::Main).quantity,
            of(aethertap::decklist::Board::Main).number.as_str()
        ),
        (4, "13")
    );
    // The printing's language is not carried at all; the printing is set and number. A commander
    // deck carries no standard marker.
    assert!(!read.standard);
}

#[tokio::test]
async fn another_users_deck_answers_not_found() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Mine").await;
    let member = instance
        .member(&admin, "mallory", &common::password())
        .await;
    let res = instance
        .send(get(&format!("/api/decks/{deck}/share"), Some(&member)))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reading_a_code_says_what_it_holds_and_writes_nothing() {
    let instance = Instance::new().await;
    let (code, deck) = shared_deck(&instance).await;
    let admin = instance.sign_in().await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/share/inspect",
                &json!({ "code": code }).to_string(),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    assert_eq!(body["name"], "Krenko thing");
    assert_eq!(body["author"], "admin");
    // The number of cards: the sum of the copies on the commander and main boards (1 + 4), not
    // the number of entries. The side, maybe and tokens cards of the shared deck are not in the
    // code at all, so they count nowhere.
    assert_eq!(body["cards"], 5);
    // Nothing was written: the only deck is still the one that was shared.
    let res = instance.send(get("/api/decks", Some(&admin))).await;
    let decks: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    assert_eq!(decks.as_array().unwrap().len(), 1);
    assert_eq!(decks[0]["id"], deck);
}

#[tokio::test]
async fn an_imported_deck_gets_the_commander_format_only_with_a_commander() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // The shared deck holds a commander: the code says so, and the import would take the format.
    let (code, _deck) = shared_deck(&instance).await;
    let read = share::decode(&code).unwrap();
    assert_eq!(share::import_format(&read), Some("commander"));
    // A deck without one shares the same way, and would import with no format.
    let plain = instance.new_deck(&admin, "No lead").await;
    instance
        .seed(
            plain,
            Seeded {
                id: "bolt-plain",
                name: "Lightning Bolt",
                set: "sta",
                number: "13",
                lang: "en",
                board: "main",
                quantity: 1,
            },
        )
        .await;
    let res = instance
        .send(get(&format!("/api/decks/{plain}/share"), Some(&admin)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let code = serde_json::from_str::<Value>(&text(res).await).unwrap()["code"]
        .as_str()
        .unwrap()
        .to_owned();
    let read = share::decode(&code).unwrap();
    assert_eq!(read.cards.len(), 1);
    assert_eq!(share::import_format(&read), None);
}

#[tokio::test]
async fn a_standard_decks_code_carries_the_standard_marker() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Standard thing").await;
    instance
        .seed(
            deck,
            Seeded {
                id: "bolt-std",
                name: "Lightning Bolt",
                set: "sta",
                number: "13",
                lang: "en",
                board: "main",
                quantity: 1,
            },
        )
        .await;
    let res = instance
        .send(with_cookie(
            write(
                Method::PATCH,
                &format!("/api/decks/{deck}"),
                &json!({ "format": "standard" }).to_string(),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = instance
        .send(get(&format!("/api/decks/{deck}/share"), Some(&admin)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let code = serde_json::from_str::<Value>(&text(res).await).unwrap()["code"]
        .as_str()
        .unwrap()
        .to_owned();
    let read = share::decode(&code).unwrap();
    // The code carries the standard marker, and the import would take the format standard.
    assert!(read.standard);
    assert_eq!(share::import_format(&read), Some("standard"));
}

/// A varint, LEB128, as the code's own writer writes them.
fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return;
        }
        byte |= 0x80;
        out.push(byte);
    }
}
/// A length-delimited UTF-8 string, as the code's own writer writes them.
fn put_text(out: &mut Vec<u8>, text: &str) {
    put_varint(out, text.len() as u64);
    out.extend_from_slice(text.as_bytes());
}

#[tokio::test]
async fn an_old_code_with_side_maybe_and_tokens_decodes_with_those_cards_skipped() {
    // The packing an older Aethertap wrote: side, maybe and tokens boards beside the main ones.
    let mut raw = Vec::new();
    put_text(&mut raw, "Old thing");
    put_text(&mut raw, "admin");
    put_varint(&mut raw, 5);
    for (board, set, number, quantity) in [
        (0u8, "c19", "221", 1u32),
        (1, "sta", "13", 4),
        (2, "plst", "232", 2),
        (3, "c21", "221", 1),
        (4, "c19", "255", 3),
    ] {
        raw.push(board);
        put_varint(&mut raw, 1); // one set
        raw.push(u8::try_from(set.len()).unwrap());
        raw.extend_from_slice(set.as_bytes());
        put_varint(&mut raw, 1); // one card
        let mut v = number.parse::<u64>().unwrap() * 4;
        if quantity != 1 {
            v |= 1;
        }
        put_varint(&mut raw, v);
        if quantity != 1 {
            put_varint(&mut raw, u64::from(quantity));
        }
    }
    let code = share::deflate(&raw).unwrap();
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/share/inspect",
                &json!({ "code": code }).to_string(),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    assert_eq!(body["name"], "Old thing");
    // The card count is the commander and main copies only (1 + 4): the skipped boards' cards
    // are not imported and not counted.
    assert_eq!(body["cards"], 5);
}

#[tokio::test]
async fn bad_codes_are_refused_in_plain_words_and_write_nothing() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let cases = [
        "not a code".to_owned(),
        "AETH2:AAAA".to_owned(),
        format!("{}{}", share::PREFIX, "A".repeat(share::CODE_MAX)),
    ];
    for code in cases {
        for path in ["/api/share/inspect", "/api/share/import"] {
            let res = instance
                .send(with_cookie(
                    write(Method::POST, path, &json!({ "code": code }).to_string()),
                    &admin,
                ))
                .await;
            assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{path}");
            let body: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
            let error = body["error"].as_str().unwrap();
            assert!(
                !error.is_empty() && !error.contains("GRIM"),
                "{path}: {error}"
            );
        }
    }
    // No deck was made by any refusal.
    let res = instance.send(get("/api/decks", Some(&admin))).await;
    let decks: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    assert_eq!(decks.as_array().unwrap().len(), 0);
}

/// The share code of a deck, asked of its own owner.
async fn share_code(instance: &Instance, cookie: &str, deck: i64) -> String {
    let res = instance
        .send(get(&format!("/api/decks/{deck}/share"), Some(cookie)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str::<Value>(&text(res).await).unwrap()["code"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// The author a deck answers with on its own page.
async fn author_of(instance: &Instance, cookie: &str, deck: i64) -> String {
    let res = instance
        .send(get(&format!("/api/decks/{deck}"), Some(cookie)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str::<Value>(&text(res).await).unwrap()["author"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// A deck of the admin's holding another's author, the way an import from a share code would
/// have left it, with one card on each of the commander, main and side boards. Returns the
/// deck's id. The `tag` keeps each call's card printings their own.
async fn foreign_deck(instance: &Instance, tag: &str) -> i64 {
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Theirs").await;
    for (name, set, number, board) in [
        ("Sol Ring", "c19", "221", "commander"),
        ("Lightning Bolt", "sta", "13", "main"),
        ("Swamp", "sta", "260", "side"),
    ] {
        let id = format!("card-{tag}-{board}");
        instance
            .seed(
                deck,
                Seeded {
                    id: &id,
                    name,
                    set,
                    number,
                    lang: "en",
                    board,
                    quantity: 1,
                },
            )
            .await;
    }
    sqlx::query("UPDATE decks SET author = ? WHERE id = ?")
        .bind("alpha")
        .bind(deck)
        .execute(&instance.state.db)
        .await
        .unwrap();
    deck
}

/// The id of the deck's one card on a board.
async fn card_on(instance: &Instance, deck: i64, board: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM deck_cards WHERE deck_id = ? AND board = ?")
        .bind(deck)
        .bind(board)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}

/// The author a deck's page answers with after one request on it.
async fn patch_author(instance: &Instance, cookie: &str, path: &str, body: Value) -> Value {
    let res = instance
        .send(with_cookie(
            write(Method::PATCH, path, &body.to_string()),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK, "{path}");
    serde_json::from_str::<Value>(&text(res).await).unwrap()
}

#[tokio::test]
async fn a_decks_author_is_its_owner_and_follows_a_rename() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // A new deck stores no author of its own: its author is its owner, and the deck list says
    // the same.
    let deck = instance.new_deck(&admin, "Mine").await;
    assert_eq!(author_of(&instance, &admin, deck).await, "admin");
    let res = instance.send(get("/api/decks", Some(&admin))).await;
    let decks: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    assert_eq!(decks[0]["author"], "admin");
    // A rename of the owner moves the author with it: nothing was stored for the deck.
    sqlx::query("UPDATE users SET username = ? WHERE id = 1")
        .bind("newname")
        .execute(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(author_of(&instance, &admin, deck).await, "newname");
}

#[tokio::test]
async fn an_import_keeps_the_codes_author_unless_it_is_the_importers_own() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // A deck holding another's author. Its code holds no cards, so importing it makes no
    // Scryfall call.
    let theirs = instance.new_deck(&admin, "Theirs").await;
    sqlx::query("UPDATE decks SET author = ? WHERE id = ?")
        .bind("alpha")
        .bind(theirs)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The code carries the deck's author, not only the sharer's name: alpha shares, the code
    // says alpha.
    let code = share_code(&instance, &admin, theirs).await;
    assert_eq!(share::decode(&code).unwrap().author, "alpha");
    // Someone else imports it: the deck keeps the code's author.
    let mallory = instance
        .member(&admin, "mallory", &common::password())
        .await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/share/import",
                &json!({ "code": code }).to_string(),
            ),
            &mallory,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let imported: Value = serde_json::from_str::<Value>(&text(res).await).unwrap();
    let imported_id = imported["id"].as_i64().unwrap();
    assert_eq!(imported["author"], "alpha");
    assert_eq!(author_of(&instance, &mallory, imported_id).await, "alpha");
    let stored: Option<String> = sqlx::query_scalar("SELECT author FROM decks WHERE id = ?")
        .bind(imported_id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(stored.as_deref(), Some("alpha"));
    // Sharing that deck again carries its author, not the sharer.
    let again = share_code(&instance, &mallory, imported_id).await;
    assert_eq!(share::decode(&again).unwrap().author, "alpha");
    // A code whose author is the importer's own name, in another case, is the importer's own:
    // nothing is stored, and the author is the importer's username.
    let own = instance.new_deck(&admin, "Own").await;
    sqlx::query("UPDATE decks SET author = ? WHERE id = ?")
        .bind("MALLORY")
        .bind(own)
        .execute(&instance.state.db)
        .await
        .unwrap();
    let own_code = share_code(&instance, &admin, own).await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/share/import",
                &json!({ "code": own_code }).to_string(),
            ),
            &mallory,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["author"], "mallory");
    let stored: Option<String> = sqlx::query_scalar("SELECT author FROM decks WHERE id = ?")
        .bind(body["id"].as_i64().unwrap())
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(stored, None);
}

#[tokio::test]
async fn changing_the_commander_or_main_board_makes_the_owner_the_author() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // A count change on the main board.
    let deck = foreign_deck(&instance, "count").await;
    let main = card_on(&instance, deck, "main").await;
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}/cards/{main}"),
        json!({ "quantity": 2 }),
    )
    .await;
    assert_eq!(body["author"], "admin");
    // A removal from the commander board.
    let deck = foreign_deck(&instance, "remove").await;
    let commander = card_on(&instance, deck, "commander").await;
    let res = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/decks/{deck}/cards/{commander}"),
                "{}",
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["author"], "admin");
    // A move from the main board out.
    let deck = foreign_deck(&instance, "out").await;
    let main = card_on(&instance, deck, "main").await;
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}/cards/{main}"),
        json!({ "board": "side" }),
    )
    .await;
    assert_eq!(body["author"], "admin");
    // A move from the side board in.
    let deck = foreign_deck(&instance, "in").await;
    let side = card_on(&instance, deck, "side").await;
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}/cards/{side}"),
        json!({ "board": "main" }),
    )
    .await;
    assert_eq!(body["author"], "admin");
}

#[tokio::test]
async fn changes_elsewhere_leave_the_author_alone() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = foreign_deck(&instance, "elsewhere").await;
    // A count change on the side board.
    let side = card_on(&instance, deck, "side").await;
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}/cards/{side}"),
        json!({ "quantity": 3 }),
    )
    .await;
    assert_eq!(body["author"], "alpha");
    // A rename and a format.
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}"),
        json!({ "name": "Renamed", "format": "standard" }),
    )
    .await;
    assert_eq!(body["author"], "alpha");
    // A count set to what the card already holds changes nothing.
    let main = card_on(&instance, deck, "main").await;
    let body = patch_author(
        &instance,
        &admin,
        &format!("/api/decks/{deck}/cards/{main}"),
        json!({ "quantity": 1 }),
    )
    .await;
    assert_eq!(body["author"], "alpha");
    // A removal from the side board.
    let res = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/decks/{deck}/cards/{side}"),
                "{}",
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["author"], "alpha");
}
