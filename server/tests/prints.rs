//! A print's art: every slot prints its MPC Autofill art, or its Scryfall picture when it has
//! none. A card Scryfall holds no picture of, and that holds no MPC art, refuses the export by
//! name. The test of art that cannot be downloaded lives in the unit tests of the names an export
//! stops with.
mod common;
use std::net::SocketAddr;

use aethertap::identity::CSRF_HEADER;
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
use tempfile::TempDir;
use tower::ServiceExt;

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
    /// Puts a second user in with the same password, and answers a session cookie for them. A
    /// mark belongs to its maker alone, so a test signs a second user in to keep the counts apart.
    async fn sign_in_second(&self) -> String {
        let hash: PasswordHash = Argon2::default()
            .hash_password(self.password.as_bytes())
            .unwrap();
        sqlx::query(
            "INSERT INTO users (username, password_hash, must_change, created_at)
             VALUES ('second', ?, 0, 11)",
        )
        .bind(hash.to_string())
        .execute(&self.state.db)
        .await
        .unwrap();
        let body = format!(r#"{{"username":"second","password":"{}"}}"#, self.password);
        let res = self
            .send(write(Method::POST, "/api/auth/sign-in", &body))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }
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
    /// Puts one printing in the cards table.
    async fn seed_card(&self, id: &str, name: &str, data: &Value) {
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
    }
    /// Puts one row of a deck on a printing.
    async fn seed_deck_card(&self, deck_id: i64, id: &str, quantity: i64) {
        sqlx::query(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, category, position)
             VALUES (?, 'commander', ?, ?, NULL, (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards WHERE deck_id = ? AND board = 'commander'))",
        )
        .bind(deck_id)
        .bind(quantity)
        .bind(id)
        .bind(deck_id)
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// Puts the MPC scan on the print's slots of one card, or on all of them when `card` is
    /// nothing, as its owner picking that art in the print's art dialog would. A new print's
    /// slots start with no art.
    async fn scan_slots(&self, print: i64, card: Option<&str>) {
        let text: String = sqlx::query_scalar("SELECT slots FROM prints WHERE id = ?")
            .bind(print)
            .fetch_one(&self.state.db)
            .await
            .unwrap();
        let slots: Vec<Option<Value>> = serde_json::from_str(&text).unwrap();
        let art = scan_art();
        let slots: Vec<Option<Value>> = slots
            .into_iter()
            .map(|s| {
                let mut s = s?;
                if card.is_none_or(|c| s["card"].as_str() == Some(c)) {
                    s["art"] = art.clone();
                }
                Some(s)
            })
            .collect();
        sqlx::query("UPDATE prints SET slots = ? WHERE id = ?")
            .bind(serde_json::to_string(&slots).unwrap())
            .bind(print)
            .execute(&self.state.db)
            .await
            .unwrap();
    }
    /// Makes a print of the deck's commander board; returns its id.
    async fn make_print(&self, cookie: &str, deck: i64) -> i64 {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/prints",
                    &json!({ "deck_id": deck, "boards": ["commander"] }).to_string(),
                ),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
    }
    /// Asks to export; answers the refusal, which must name the cards with no art to print.
    async fn export_refusal(&self, cookie: &str, print: i64) -> String {
        let res = self
            .send(with_cookie(
                write(Method::GET, &format!("/api/prints/{print}/export-plan"), ""),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        serde_json::from_str::<Value>(&text(res).await).unwrap()["error"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

/// One printing as Scryfall answers it, with just what a print reads of it.
fn printing(id: &str, name: &str) -> Value {
    json!({
        "id": id,
        "name": name,
        "layout": "normal",
        "type_line": "Card",
        "image_uris": { "png": format!("https://cards.scryfall.io/{id}.png") }
    })
}

/// A double faced card Scryfall holds no picture of: two faces, each named by its own part. The
/// back's `image_uris` is what makes a double faced card bring its back.
fn double_faced() -> Value {
    json!({
        "id": "delver",
        "name": "Delver of Secrets // Insectile Aberration",
        "layout": "double_faced",
        "card_faces": [
            { "name": "Delver of Secrets", "image_uris": {} },
            { "name": "Insectile Aberration", "image_uris": {} }
        ]
    })
}

/// The MPC Autofill art a print's slots can carry, so a print has cards with art to print.
fn scan_art() -> Value {
    json!({"id": "scan1", "name": "Scan One", "dpi": 600, "source": "MPC Autofill"})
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

#[tokio::test]
async fn a_card_without_a_picture_refuses_the_export_by_name() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    // A card Scryfall holds no picture of and that holds no MPC art, however many copies of it
    // the print holds.
    instance
        .seed_card("bare", "Bare Card", &json!({ "name": "Bare Card" }))
        .await;
    instance.seed_deck_card(deck, "bare", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    let error = instance.export_refusal(&cookie, print).await;
    // The card is named once, however many copies of it the print holds.
    assert_eq!(error.matches("Bare Card").count(), 1, "{error}");
}

/// One print's entry of the list, found by its id.
async fn print_entry(instance: &Instance, cookie: &str, print: i64) -> Value {
    let req = with_cookie(
        Request::builder()
            .uri("/api/prints")
            .body(Body::empty())
            .unwrap(),
        cookie,
    );
    let res = instance.send(req).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    list.as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == json!(print))
        .cloned()
        .expect("the print in the list")
}

#[tokio::test]
async fn the_print_queue_counts_the_cards_with_no_art() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("bare", "Bare Card", &json!({ "name": "Bare Card" }))
        .await;
    instance
        .seed_card("moko", "Twilight Moko", &printing("moko", "Twilight Moko"))
        .await;
    // One card with art to print, one without; the print's empty slots count nothing.
    instance.seed_deck_card(deck, "moko", 1).await;
    instance.seed_deck_card(deck, "bare", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    instance.scan_slots(print, Some("moko")).await;
    let entry = print_entry(&instance, &cookie, print).await;
    assert_eq!(entry["no_art"], json!(1));
    assert_eq!(entry["cards"], json!(2));
    // The very cards the export's refusal names, each counted once.
    let refusal = instance.export_refusal(&cookie, print).await;
    assert!(refusal.contains("Bare Card"), "{refusal}");
    assert!(!refusal.contains("Twilight Moko"), "{refusal}");

    // A print with all its art counts none.
    let deck2 = instance.new_deck(&cookie, "Deck two").await;
    instance.seed_deck_card(deck2, "moko", 1).await;
    let print2 = instance.make_print(&cookie, deck2).await;
    instance.scan_slots(print2, None).await;
    let entry2 = print_entry(&instance, &cookie, print2).await;
    assert_eq!(entry2["no_art"], json!(0));
    assert_eq!(entry2["cards"], json!(1));
}

#[tokio::test]
async fn both_faces_of_a_double_faced_card_are_named() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card(
            "delver",
            "Delver of Secrets // Insectile Aberration",
            &double_faced(),
        )
        .await;
    instance.seed_deck_card(deck, "delver", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let error = instance.export_refusal(&cookie, print).await;
    // Each face is named by its own part.
    assert!(error.contains("Delver of Secrets"), "{error}");
    assert!(error.contains("Insectile Aberration"), "{error}");
}

#[tokio::test]
async fn a_slot_without_art_exports_from_scryfall() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    // The print holds no MPC art: its export prints the cards' Scryfall pictures.
    export(&instance, &cookie, print).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(view["exported"]["sol-ring"], json!(2));
}

/// Marks a print as printed; the answer must be OK.
async fn mark_printed_ok(instance: &Instance, cookie: &str, print: i64) -> Value {
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/prints/{print}/printed"), "{}"),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str(&text(res).await).unwrap()
}

/// Takes a mark back; the answer is the print's new state.
async fn unmark_printed_ok(instance: &Instance, cookie: &str, print: i64, mark: i64) -> Value {
    let res = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/prints/{print}/printed/{mark}"),
                "{}",
            ),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str(&text(res).await).unwrap()
}

/// Reads the print back as its owner sees it.
async fn get_print_ok(instance: &Instance, cookie: &str, print: i64) -> Value {
    let res = instance
        .send(with_cookie(
            write(Method::GET, &format!("/api/prints/{print}"), ""),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str(&text(res).await).unwrap()
}

/// Deletes the print.
async fn delete_print_ok(instance: &Instance, cookie: &str, print: i64) {
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/prints/{print}"), "{}"),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn marking_twice_doubles_the_number() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    instance.scan_slots(print, None).await;
    let first = mark_printed_ok(&instance, &cookie, print).await;
    let mark = first["mark"].as_i64().unwrap();
    assert!(mark > 0);
    assert_eq!(first["print"]["printed"]["sol-ring"], json!(2));
    let second = mark_printed_ok(&instance, &cookie, print).await;
    assert_ne!(second["mark"].as_i64().unwrap(), mark);
    assert_eq!(second["print"]["printed"]["sol-ring"], json!(4));
}

#[tokio::test]
async fn a_second_printing_of_the_same_card_shows_the_total() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance
        .seed_card("sol-a", "Sol Ring", &printing("sol-a", "Sol Ring"))
        .await;
    // A second printing of the same card, under the first one's oracle id, as Scryfall's cards
    // table holds both.
    sqlx::query(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at)
         VALUES ('sol-b', 'oracle-sol-a', 'Sol Ring', ?, 1)",
    )
    .bind(printing("sol-b", "Sol Ring").to_string())
    .execute(&instance.state.db)
    .await
    .unwrap();
    let my_deck = instance.new_deck(&cookie, "Mine").await;
    let their_deck = instance.new_deck(&cookie, "Theirs").await;
    instance.seed_deck_card(my_deck, "sol-a", 1).await;
    instance.seed_deck_card(their_deck, "sol-b", 1).await;
    let my_print = instance.make_print(&cookie, my_deck).await;
    let their_print = instance.make_print(&cookie, their_deck).await;
    instance.scan_slots(my_print, None).await;
    instance.scan_slots(their_print, None).await;
    let mine = mark_printed_ok(&instance, &cookie, my_print).await;
    assert_eq!(mine["print"]["printed"]["sol-a"], json!(1));
    // The print of the other printing counts with the first: its mark answers with both copies.
    let theirs = mark_printed_ok(&instance, &cookie, their_print).await;
    assert_eq!(theirs["print"]["printed"]["sol-b"], json!(2));
    // Reading the first print back shows the total there too.
    let again = get_print_ok(&instance, &cookie, my_print).await;
    assert_eq!(again["printed"]["sol-a"], json!(2));
}

#[tokio::test]
async fn deleting_a_print_keeps_its_count_on_the_others() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance
        .seed_card("sol-a", "Sol Ring", &printing("sol-a", "Sol Ring"))
        .await;
    sqlx::query(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at)
         VALUES ('sol-b', 'oracle-sol-a', 'Sol Ring', ?, 1)",
    )
    .bind(printing("sol-b", "Sol Ring").to_string())
    .execute(&instance.state.db)
    .await
    .unwrap();
    let my_deck = instance.new_deck(&cookie, "Mine").await;
    let their_deck = instance.new_deck(&cookie, "Theirs").await;
    instance.seed_deck_card(my_deck, "sol-a", 1).await;
    instance.seed_deck_card(their_deck, "sol-b", 1).await;
    let my_print = instance.make_print(&cookie, my_deck).await;
    let their_print = instance.make_print(&cookie, their_deck).await;
    instance.scan_slots(my_print, None).await;
    instance.scan_slots(their_print, None).await;
    mark_printed_ok(&instance, &cookie, my_print).await;
    mark_printed_ok(&instance, &cookie, their_print).await;
    delete_print_ok(&instance, &cookie, my_print).await;
    // The count outlives the print: the other print still shows both copies.
    let theirs = get_print_ok(&instance, &cookie, their_print).await;
    assert_eq!(theirs["printed"]["sol-b"], json!(2));
    // The printed print's mark names no print now, and stays with the card.
    let orphans: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM print_marks WHERE print_id IS NULL")
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(orphans, 1);
}

#[tokio::test]
async fn taking_a_mark_back_lowers_the_number() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    instance.scan_slots(print, None).await;
    let first = mark_printed_ok(&instance, &cookie, print).await;
    let mark = first["mark"].as_i64().unwrap();
    mark_printed_ok(&instance, &cookie, print).await;
    let after = unmark_printed_ok(&instance, &cookie, print, mark).await;
    // The answer is the print itself, with one mark's worth left.
    assert_eq!(after["id"], json!(print));
    assert_eq!(after["printed"]["sol-ring"], json!(2));
}

#[tokio::test]
async fn anothers_print_and_mark_answer_not_found_and_go_unseen() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let other = instance.sign_in_second().await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    let their_deck = instance.new_deck(&other, "Theirs").await;
    instance.seed_deck_card(their_deck, "sol-ring", 2).await;
    let their_print = instance.make_print(&other, their_deck).await;
    instance.scan_slots(their_print, None).await;
    let marked = mark_printed_ok(&instance, &other, their_print).await;
    let their_mark = marked["mark"].as_i64().unwrap();
    assert_eq!(marked["print"]["printed"]["sol-ring"], json!(2));
    // Their print, their mark, and their mark under another print all answer 404 to the other
    // user, before anything is written.
    let res = instance
        .send(with_cookie(
            write(Method::GET, &format!("/api/prints/{their_print}"), ""),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                &format!("/api/prints/{their_print}/printed"),
                "{}",
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    let res = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/prints/{their_print}/printed/{their_mark}"),
                "{}",
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    let my_deck = instance.new_deck(&cookie, "Mine").await;
    instance.seed_deck_card(my_deck, "sol-ring", 1).await;
    let my_print = instance.make_print(&cookie, my_deck).await;
    instance.scan_slots(my_print, None).await;
    let res = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/prints/{my_print}/printed/{their_mark}"),
                "{}",
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    // The same card, so both users mark it, but each sees only their own copies.
    let mine = mark_printed_ok(&instance, &cookie, my_print).await;
    assert_eq!(mine["print"]["printed"]["sol-ring"], json!(1));
    // And my print is not theirs to read either.
    let res = instance
        .send(with_cookie(
            write(Method::GET, &format!("/api/prints/{my_print}"), ""),
            &other,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn marking_counts_cards_without_art_and_an_empty_print_is_refused() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    // A print with no card at all is refused, and stores nothing.
    let empty_deck = instance.new_deck(&cookie, "Empty").await;
    let empty = instance.make_print(&cookie, empty_deck).await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/prints/{empty}/printed"), "{}"),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let body = text(res).await;
    assert!(body.contains("This print has no card with art"), "{body}");
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM print_mark_cards")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(rows, 0);
    // The refused print still reads, with nothing printed on any card.
    let print_view = get_print_ok(&instance, &cookie, empty).await;
    assert_eq!(print_view["printed"], json!({}));
    // Art lives in the print only: a slot with no art prints its Scryfall picture, and marking
    // counts it like any other card.
    let marked = mark_printed_ok(&instance, &cookie, print).await;
    assert_eq!(marked["print"]["printed"]["sol-ring"], json!(1));
}

#[tokio::test]
async fn a_new_print_starts_with_every_slot_without_art() {
    // Art lives only in a print now: a deck's cards hold none, so a new print of any deck
    // starts with every slot's art null; every slot prints its Scryfall picture until art is
    // found.
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    for (id, name) in [("sol-ring", "Sol Ring"), ("opt", "Opt")] {
        instance.seed_card(id, name, &printing(id, name)).await;
    }
    instance.seed_deck_card(deck, "sol-ring", 2).await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let text: String = sqlx::query_scalar("SELECT slots FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let slots: Vec<Option<Value>> = serde_json::from_str(&text).unwrap();
    assert_eq!(slots.len(), 3);
    for slot in slots.into_iter().flatten() {
        assert_eq!(slot["art"], Value::Null, "a slot starts with no art");
        assert_eq!(slot["by_hand"], json!(false));
        assert_eq!(slot["not_found"], json!(false));
    }
}

#[tokio::test]
async fn a_new_print_starts_at_scryfall_s_resolution_whatever_the_preset_holds() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // The preset the user used last holds a DPI, upscaling and search fields of its own.
    sqlx::query(
        r#"UPDATE presets SET sheet = '{"page_width_mm":300,"dpi":2400,"dpi_auto":false,"ai":{"enabled":true,"double_pass":true,"apply":"all"},"art":{"contributors":["Someone"],"tags":["Retro"],"text":"Rebecca","language":"JA","min_dpi":1200}}' WHERE locked = 1"#,
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let sheet: String = sqlx::query_scalar("SELECT sheet FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let v: Value = serde_json::from_str(&sheet).unwrap();
    // The page setup is the preset's; the art, the upscaling and the DPI are the print's own:
    // every slot's art is Scryfall's, at its own 300 DPI, with the DPI following the art found.
    assert_eq!(v["page_width_mm"].as_f64(), Some(300.0));
    assert_eq!(v["dpi"], json!(300));
    assert_eq!(v["dpi_auto"], json!(true));
    assert_eq!(
        v["ai"],
        json!({ "enabled": false, "double_pass": false, "apply": "low_res" })
    );
    assert_eq!(
        v["art"],
        json!({ "contributors": [], "tags": [], "text": "", "language": "EN", "min_dpi": null })
    );
}

#[tokio::test]
async fn a_print_reads_back_the_cutting_it_was_saved_with() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    // Cutting that is not the built-in's.
    let cutting = json!({
        "cut_layer": true, "cut_file": true, "fill_gaps": true,
        "cut_spot": "CutContour", "marks": "silhouette", "marks_inset_mm": 12.25
    });
    let (status, _) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({ "sheet": { "cutting": cutting } }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let saved = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(saved["sheet"]["cutting"], cutting);
}

#[tokio::test]
async fn a_preset_holds_only_the_page_setup() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let sheet = json!({
        "page_width_mm": 300, "page_height_mm": 400, "columns": 3, "rows": 3,
        "bleed_mm": 2, "gap_x_mm": 0, "gap_y_mm": 0,
        "dpi": 2400, "dpi_auto": false,
        "offset_x_mm": 0, "offset_y_mm": 0, "rotation_deg": 0,
        "page_lines": false, "page_numbers": false, "guides": true,
        "guide_color": "#a1a1a1", "guide_width_mm": 0.15, "guide_shape": "ticks",
        "guide_length_mm": 3, "guide_place": "centre",
        "cutting": { "cut_layer": false, "cut_file": false, "fill_gaps": false,
                     "cut_spot": "CutContour", "marks": "none", "marks_inset_mm": 15.5 },
        "ai": { "enabled": true, "double_pass": true, "apply": "all" },
        "art": { "contributors": ["Someone"], "tags": [], "text": "", "language": "EN", "min_dpi": null },
    });
    let (status, list) = ask(
        &instance,
        &cookie,
        Method::POST,
        "/api/presets",
        &json!({ "name": "Mine", "sheet": sheet }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = list
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == json!("Mine"))
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let stored: String = sqlx::query_scalar("SELECT sheet FROM presets WHERE id = ?")
        .bind(id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let v: Value = serde_json::from_str(&stored).unwrap();
    // The art, the upscaling and the DPI that were sent are dropped for the built-in's values;
    // the page setup stays.
    assert_eq!(v["dpi"], json!(600));
    assert_eq!(v["dpi_auto"], json!(true));
    assert_eq!(
        v["ai"],
        json!({ "enabled": false, "double_pass": false, "apply": "low_res" })
    );
    assert_eq!(
        v["art"],
        json!({ "contributors": [], "tags": [], "text": "", "language": "EN", "min_dpi": null })
    );
    assert_eq!(v["page_width_mm"].as_f64(), Some(300.0));
    assert_eq!(v["guides"], json!(true));
}

#[tokio::test]
async fn a_slot_sent_with_the_old_field_is_accepted() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    // An app offline during the update still sends the old field; it is accepted and dropped.
    let body = json!({ "slots": [
        { "card": "opt", "face": 0, "art": null, "from_scryfall": true }
    ]});
    let (status, answer) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &body.to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let slot = &answer["slots"][0];
    assert!(slot.get("from_scryfall").is_none());
    assert_eq!(slot["by_hand"], json!(false));
    assert_eq!(slot["not_found"], json!(false));
}

#[tokio::test]
async fn a_deck_card_refuses_art_like_any_unknown_field() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 1).await;
    let card_id: i64 = sqlx::query_scalar("SELECT id FROM deck_cards")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let res = instance
        .send(with_cookie(
            write(
                Method::PATCH,
                &format!("/api/decks/{deck}/cards/{card_id}"),
                &json!({ "art": { "face": 0, "art": scan_art() } }).to_string(),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    // Nothing changed: the deck card still holds its printing and its quantity.
    let held: (String, i64) = sqlx::query_as("SELECT scryfall_id, quantity FROM deck_cards")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(held, ("sol-ring".to_owned(), 1));
}

#[tokio::test]
async fn a_new_print_starts_from_the_preset_its_own_user_used_last() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let second = instance.sign_in_second().await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    let other: i64 = sqlx::query_scalar(
        "INSERT INTO presets (name, user_id, sheet, updated_at)
         SELECT 'Draft', (SELECT id FROM users WHERE username = 'second'), sheet, 1
         FROM presets RETURNING id",
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    let preset_of = async |cookie: &str| -> i64 {
        let deck = instance.new_deck(cookie, "Deck").await;
        instance.seed_deck_card(deck, "opt", 1).await;
        let print = instance.make_print(cookie, deck).await;
        sqlx::query_scalar("SELECT preset_id FROM prints WHERE id = ?")
            .bind(print)
            .fetch_one(&instance.state.db)
            .await
            .unwrap()
    };
    let defaults = preset_of(&admin).await;
    assert_ne!(defaults, other);
    // The second user picks the other preset on a print of theirs.
    preset_of(&second).await;
    let print: i64 = sqlx::query_scalar("SELECT MAX(id) FROM prints")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let res = instance
        .send(with_cookie(
            write(
                Method::PATCH,
                &format!("/api/prints/{print}"),
                &json!({ "preset_id": other }).to_string(),
            ),
            &second,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(preset_of(&second).await, other);
    assert_eq!(preset_of(&admin).await, defaults);
}

#[tokio::test]
async fn a_deck_with_more_cards_than_a_print_holds_is_refused() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    for _ in 0..3 {
        instance.seed_deck_card(deck, "opt", 999).await;
    }
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/prints",
                &json!({ "deck_id": deck, "boards": ["commander"] }).to_string(),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(text(res).await.contains("At most 2000 cards"));
}

/// Counts the print as exported, as the browser does once it has saved the PDF.
async fn export(instance: &Instance, cookie: &str, print: i64) {
    let path = format!("/api/prints/{print}/exported");
    let (status, answer) = ask(instance, cookie, Method::POST, &path, "").await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{answer}");
}

#[tokio::test]
async fn a_finished_export_counts_its_copies_and_stays_out_of_the_marks() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    instance.scan_slots(print, None).await;
    // The finished export adds the two copies it printed; a second export counts two more.
    export(&instance, &cookie, print).await;
    let once = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(once["exported"]["sol-ring"], json!(2));
    // Mark as printed changes nothing of the exported copies...
    mark_printed_ok(&instance, &cookie, print).await;
    let marked = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(marked["printed"]["sol-ring"], json!(2));
    assert_eq!(marked["exported"]["sol-ring"], json!(2));
    // ...and an export changes nothing of the printed ones.
    export(&instance, &cookie, print).await;
    let twice = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(twice["exported"]["sol-ring"], json!(4));
    assert_eq!(twice["printed"]["sol-ring"], json!(2));
}

#[tokio::test]
async fn two_printings_of_one_card_count_together_in_the_exports() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance
        .seed_card("sol-a", "Sol Ring", &printing("sol-a", "Sol Ring"))
        .await;
    sqlx::query(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at)
         VALUES ('sol-b', 'oracle-sol-a', 'Sol Ring', ?, 1)",
    )
    .bind(printing("sol-b", "Sol Ring").to_string())
    .execute(&instance.state.db)
    .await
    .unwrap();
    let my_deck = instance.new_deck(&cookie, "Mine").await;
    let their_deck = instance.new_deck(&cookie, "Theirs").await;
    instance.seed_deck_card(my_deck, "sol-a", 1).await;
    instance.seed_deck_card(their_deck, "sol-b", 1).await;
    let my_print = instance.make_print(&cookie, my_deck).await;
    let their_print = instance.make_print(&cookie, their_deck).await;
    instance.scan_slots(my_print, None).await;
    instance.scan_slots(their_print, None).await;
    export(&instance, &cookie, my_print).await;
    export(&instance, &cookie, their_print).await;
    // The two printings of the one card answer each with both copies.
    let mine = get_print_ok(&instance, &cookie, my_print).await;
    assert_eq!(mine["exported"]["sol-a"], json!(2));
    let theirs = get_print_ok(&instance, &cookie, their_print).await;
    assert_eq!(theirs["exported"]["sol-b"], json!(2));
}

#[tokio::test]
async fn two_users_export_counts_stay_apart() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let other = instance.sign_in_second().await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    let my_deck = instance.new_deck(&cookie, "Mine").await;
    instance.seed_deck_card(my_deck, "sol-ring", 2).await;
    let my_print = instance.make_print(&cookie, my_deck).await;
    instance.scan_slots(my_print, None).await;
    export(&instance, &cookie, my_print).await;
    let their_deck = instance.new_deck(&other, "Theirs").await;
    instance.seed_deck_card(their_deck, "sol-ring", 1).await;
    let their_print = instance.make_print(&other, their_deck).await;
    instance.scan_slots(their_print, None).await;
    export(&instance, &other, their_print).await;
    // Each sees the copies their own exports made, and nothing of the other's.
    let mine = get_print_ok(&instance, &cookie, my_print).await;
    assert_eq!(mine["exported"]["sol-ring"], json!(2));
    let theirs = get_print_ok(&instance, &other, their_print).await;
    assert_eq!(theirs["exported"]["sol-ring"], json!(1));
}

/// A print of one card with a scan, ready to export.
async fn ready_print(instance: &Instance, cookie: &str, card: &str) -> i64 {
    instance.seed_card(card, card, &printing(card, card)).await;
    let deck = instance.new_deck(cookie, card).await;
    instance.seed_deck_card(deck, card, 2).await;
    let print = instance.make_print(cookie, deck).await;
    instance.scan_slots(print, None).await;
    print
}

#[tokio::test]
async fn the_browser_gets_what_it_needs_and_its_finished_pdf_counts() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let print = ready_print(&instance, &cookie, "sol-ring").await;
    let path = format!("/api/prints/{print}/export-plan");
    let (status, plan) = ask(&instance, &cookie, Method::GET, &path, "").await;
    assert_eq!(status, StatusCode::OK);
    // One picture for both copies, asked from this server.
    assert_eq!(plan["slots"], json!([0, 0]));
    assert_eq!(plan["pieces"].as_array().unwrap().len(), 1);
    assert_eq!(plan["pieces"][0]["name"], "sol-ring");
    assert_eq!(plan["file"], "sol-ring");
    assert_eq!(plan["pieces"][0]["upscale"], false);
    let source = plan["pieces"][0]["source"].as_str().unwrap();
    assert!(source.starts_with("/img/"), "{source}");
    assert!(plan["sheet"]["dpi"].is_number());
    // Asking counts nothing; the finished PDF does.
    let before = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(before["exported"], json!({}));
    let path = format!("/api/prints/{print}/exported");
    let (status, _) = ask(&instance, &cookie, Method::POST, &path, "").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let after = get_print_ok(&instance, &cookie, print).await;
    assert_eq!(after["exported"]["sol-ring"], 2);
}

/// Sends a request as the cookie's user and answers its status and body.
async fn ask(
    instance: &Instance,
    cookie: &str,
    method: Method,
    path: &str,
    body: &str,
) -> (StatusCode, Value) {
    let res = instance
        .send(with_cookie(write(method, path, body), cookie))
        .await;
    let status = res.status();
    (
        status,
        serde_json::from_str(&text(res).await).unwrap_or(Value::Null),
    )
}

/// The admin's print of one card with no picture, the second user, and their cookies.
async fn a_print_to_send(instance: &Instance) -> (String, String, i64, i64) {
    let cookie = instance.sign_in().await;
    let second = instance.sign_in_second().await;
    let deck = instance.new_deck(&cookie, "Gift").await;
    instance
        .seed_card("bare", "Bare Card", &json!({ "name": "Bare Card" }))
        .await;
    instance.seed_deck_card(deck, "bare", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    let to: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'second'")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    (cookie, second, print, to)
}

#[tokio::test]
async fn a_print_is_sent_only_with_art_and_to_somebody_else() {
    let instance = Instance::new().await;
    let (cookie, _, print, to) = a_print_to_send(&instance).await;
    let send = format!("/api/prints/{print}/send");
    let body = json!({ "user_id": to }).to_string();
    // A card with no picture: neither sent nor queued, the card named.
    let queue = format!("/api/print-queue/{print}");
    for (path, body) in [(&send, body.as_str()), (&queue, "")] {
        let (status, answer) = ask(&instance, &cookie, Method::POST, path, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(answer["error"], "No art to print for: Bare Card");
    }
    instance.scan_slots(print, None).await;
    // Not to oneself, nor to nobody.
    let own = json!({ "user_id": 1 }).to_string();
    let (status, _) = ask(&instance, &cookie, Method::POST, &send, &own).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = ask(
        &instance,
        &cookie,
        Method::POST,
        &send,
        r#"{"user_id":999}"#,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_sent_print_waits_is_accepted_and_never_changes() {
    let instance = Instance::new().await;
    let (cookie, second, print, to) = a_print_to_send(&instance).await;
    let send = format!("/api/prints/{print}/send");
    let body = json!({ "user_id": to }).to_string();
    instance.scan_slots(print, None).await;
    // Sent twice before an answer: one waiting copy.
    for _ in 0..2 {
        let (status, people) = ask(&instance, &cookie, Method::POST, &send, &body).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            people,
            json!([{ "id": to, "username": "second", "state": "waiting" }])
        );
    }
    let received = "/api/received-prints";
    let (_, list) = ask(&instance, &second, Method::GET, received, "").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let got = &list[0];
    assert_eq!(
        (&got["from"], &got["waiting"], &got["cards"], &got["queued"]),
        (&json!("admin"), &json!(true), &json!(2), &json!(false))
    );
    assert_eq!(got["preset"], "Default");
    let id = got["id"].as_i64().unwrap();
    // Its sheets can be looked at; until it is accepted nothing is exported, queued or marked.
    let look = get_print_ok(&instance, &second, id).await;
    assert_eq!(
        look["received"],
        json!({ "from": "admin", "waiting": true })
    );
    assert_eq!(look["deck_id"], Value::Null);
    assert!(look["slots"][0].get("origin").is_none());
    for path in [
        format!("/api/prints/{id}/exported"),
        format!("/api/print-queue/{id}"),
        format!("/api/prints/{id}/printed"),
    ] {
        let (status, answer) = ask(&instance, &second, Method::POST, &path, "").await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(answer["error"], "Accept the print first");
    }
    // The sender cannot reach the copy.
    let (status, _) = ask(
        &instance,
        &cookie,
        Method::GET,
        &format!("/api/prints/{id}"),
        "",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let accept = format!("{received}/{id}/accept");
    let (status, _) = ask(&instance, &cookie, Method::POST, &accept, "").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Accepted: in their queue with its sender's name, beside their own prints, not among them.
    let (status, list) = ask(&instance, &second, Method::POST, &accept, "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&list[0]["waiting"], &list[0]["queued"]),
        (&json!(false), &json!(true))
    );
    let (_, queue) = ask(&instance, &second, Method::GET, "/api/print-queue", "").await;
    assert_eq!(
        (&queue[0]["id"], &queue[0]["from"]),
        (&json!(id), &json!("admin"))
    );
    let (_, own) = ask(&instance, &second, Method::GET, "/api/prints", "").await;
    assert_eq!(own, json!([]));
    let (status, _) = ask(&instance, &second, Method::POST, &accept, "").await;
    assert_eq!(status, StatusCode::NOT_FOUND, "answered once");
    // Never changed, nor sent on.
    for (method, path, body) in [
        (
            Method::PATCH,
            format!("/api/prints/{id}"),
            json!({ "name": "Mine" }).to_string(),
        ),
        (
            Method::POST,
            format!("/api/prints/{id}/send"),
            json!({ "user_id": 1 }).to_string(),
        ),
    ] {
        let (status, answer) = ask(&instance, &second, method, &path, &body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(answer["error"], "A print sent to you cannot be changed");
    }
    // It outlives the print it came from, and exports and counts as theirs.
    delete_print_ok(&instance, &cookie, print).await;
    export(&instance, &second, id).await;
    let kept = get_print_ok(&instance, &second, id).await;
    assert_eq!(kept["exported"]["bare"], 2);
    let (_, list) = ask(&instance, &second, Method::GET, received, "").await;
    assert!(list[0]["exported_at"].is_i64());
}

#[tokio::test]
async fn a_refused_print_goes_and_its_sender_sees_it() {
    let instance = Instance::new().await;
    let (cookie, second, print, to) = a_print_to_send(&instance).await;
    instance.scan_slots(print, None).await;
    let send = format!("/api/prints/{print}/send");
    let body = json!({ "user_id": to }).to_string();
    let (_, _) = ask(&instance, &cookie, Method::POST, &send, &body).await;
    let received = "/api/received-prints";
    let (_, list) = ask(&instance, &second, Method::GET, received, "").await;
    let id = list[0]["id"].as_i64().unwrap();
    let refuse = format!("{received}/{id}/refuse");
    let (status, _) = ask(&instance, &cookie, Method::POST, &refuse, "").await;
    assert_eq!(status, StatusCode::NOT_FOUND, "only its receiver answers");
    let (status, _) = ask(&instance, &second, Method::POST, &refuse, "").await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = ask(&instance, &second, Method::GET, received, "").await;
    assert_eq!(list, json!([]));
    let recipients = format!("/api/prints/{print}/recipients");
    let (_, people) = ask(&instance, &cookie, Method::GET, &recipients, "").await;
    assert_eq!(people[0]["state"], "refused");
    // Sending it again asks them again.
    let (_, people) = ask(&instance, &cookie, Method::POST, &send, &body).await;
    assert_eq!(people[0]["state"], "waiting");
    let (_, list) = ask(&instance, &second, Method::GET, received, "").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_change_from_an_older_page_is_refused_and_nothing_is_written() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    // The moment the page loaded the print at, and the cards it holds.
    let view = get_print_ok(&instance, &cookie, print).await;
    let at = view["updated_at"].as_i64().unwrap();
    // Another device saves: the print holds other cards and moves on.
    let other = {
        let mut slots = view["slots"].as_array().unwrap().clone();
        slots[0]["art"] = scan_art();
        slots
    };
    sqlx::query("UPDATE prints SET slots = ?, updated_at = ? WHERE id = ?")
        .bind(serde_json::to_string(&other).unwrap())
        .bind(at + 60)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The page's Save carries its own moment and the cards it loaded with.
    let (status, answer) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({ "slots": view["slots"], "sheet": view["sheet"], "updated_at": at }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        answer["error"],
        "This print changed on another device. Reload it."
    );
    // Nothing is written: the print still holds the other device's cards and its newer moment.
    let held: (String, i64) = sqlx::query_as("SELECT slots, updated_at FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(held.1, at + 60);
    assert_eq!(held.0, serde_json::to_string(&other).unwrap());
}

#[tokio::test]
async fn a_second_save_within_the_same_second_is_still_a_conflict() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    // The print last changed in this very second, or one the clock has not reached yet.
    let at = view["updated_at"].as_i64().unwrap() + 5;
    sqlx::query("UPDATE prints SET updated_at = ? WHERE id = ?")
        .bind(at)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    let mut slots = view["slots"].clone();
    slots[0]["art"] = scan_art();
    let path = format!("/api/prints/{print}");
    let first = json!({ "slots": slots, "updated_at": at }).to_string();
    let (status, saved) = ask(&instance, &cookie, Method::PATCH, &path, &first).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["updated_at"], json!(at + 1));
    // Another page still knows only the moment before that save.
    let second = json!({ "slots": view["slots"], "updated_at": at }).to_string();
    let (status, _) = ask(&instance, &cookie, Method::PATCH, &path, &second).await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn a_change_the_stored_print_already_holds_is_no_conflict() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    let at = view["updated_at"].as_i64().unwrap();
    // The very change went in already and the print moved on: the app sends it again because the
    // answer to it was lost.
    let before: String = sqlx::query_scalar("SELECT slots FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE prints SET updated_at = ? WHERE id = ?")
        .bind(at + 60)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    let (status, answer) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({
            "slots": view["slots"],
            "sheet": view["sheet"],
            "updated_at": at
        })
        .to_string(),
    )
    .await;
    // The stored print already holds what the change carries: it answers as for a save, and the
    // cards stay as they are.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["id"], json!(print));
    let held: String = sqlx::query_scalar("SELECT slots FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(held, before);
}

#[tokio::test]
async fn a_change_without_the_moment_saves_as_it_always_did() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    let at = view["updated_at"].as_i64().unwrap();
    // Another device moved the print on.
    sqlx::query("UPDATE prints SET updated_at = ? WHERE id = ?")
        .bind(at + 60)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The change carries no moment: an older app's waiting change still arrives.
    let mut changed = view["slots"].as_array().unwrap().clone();
    changed[0]["art"] = scan_art();
    let (status, answer) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({ "slots": changed }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["slots"][0]["art"], scan_art());
}

#[tokio::test]
async fn a_rename_saves_even_when_the_print_moved_on() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    let at = view["updated_at"].as_i64().unwrap();
    sqlx::query("UPDATE prints SET updated_at = ? WHERE id = ?")
        .bind(at + 60)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The name does not carry the moment.
    let (status, answer) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({ "name": "New name" }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["name"], json!("New name"));
}

#[tokio::test]
async fn a_preset_change_carries_the_moment_too() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("opt", "Opt", &printing("opt", "Opt"))
        .await;
    instance.seed_deck_card(deck, "opt", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let view = get_print_ok(&instance, &cookie, print).await;
    let at = view["updated_at"].as_i64().unwrap();
    // A preset of the user's own.
    let (status, list) = ask(
        &instance,
        &cookie,
        Method::POST,
        "/api/presets",
        &json!({ "name": "Mine", "sheet": view["sheet"] }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let preset = list
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == json!("Mine"))
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    // Another device moved the print on.
    sqlx::query("UPDATE prints SET updated_at = ? WHERE id = ?")
        .bind(at + 60)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The preset change carries the page's old moment: refused, the stored preset stands.
    let (status, _) = ask(
        &instance,
        &cookie,
        Method::PATCH,
        &format!("/api/prints/{print}"),
        &json!({ "preset_id": preset, "updated_at": at }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let held: Option<i64> = sqlx::query_scalar("SELECT preset_id FROM prints WHERE id = ?")
        .bind(print)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(held, view["preset_id"].as_i64());
}

#[tokio::test]
async fn the_cards_without_art_are_named_apart_by_semicolons() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    // Cards whose own names hold commas.
    instance
        .seed_card(
            "krenko",
            "Krenko, Mob Boss",
            &json!({ "name": "Krenko, Mob Boss" }),
        )
        .await;
    instance
        .seed_card(
            "grenzo",
            "Grenzo, Havoc Raiser",
            &json!({ "name": "Grenzo, Havoc Raiser" }),
        )
        .await;
    instance.seed_deck_card(deck, "krenko", 1).await;
    instance.seed_deck_card(deck, "grenzo", 1).await;
    let print = instance.make_print(&cookie, deck).await;
    let error = instance.export_refusal(&cookie, print).await;
    // The commas stay in the names; the names are told apart by "; ".
    assert_eq!(
        error,
        "No art to print for: Krenko, Mob Boss; Grenzo, Havoc Raiser"
    );
}

#[tokio::test]
async fn the_plan_gathers_the_cards_art_in_one_go() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let deck = instance.new_deck(&cookie, "Deck").await;
    instance
        .seed_card("sol-ring", "Sol Ring", &printing("sol-ring", "Sol Ring"))
        .await;
    instance
        .seed_card("moko", "Twilight Moko", &printing("moko", "Twilight Moko"))
        .await;
    instance.seed_deck_card(deck, "sol-ring", 1).await;
    instance.seed_deck_card(deck, "moko", 2).await;
    let print = instance.make_print(&cookie, deck).await;
    instance.scan_slots(print, Some("moko")).await;
    let (status, plan) = ask(
        &instance,
        &cookie,
        Method::GET,
        &format!("/api/prints/{print}/export-plan"),
        "",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // Every card's art is there however many cards the print holds: each distinct picture once,
    // in the order of their first slot.
    assert_eq!(plan["slots"], json!([0, 1, 1]));
    assert_eq!(plan["pieces"][0]["name"], json!("Sol Ring"));
    assert_eq!(plan["pieces"][1]["name"], json!("Twilight Moko"));
}
