//! The game's deck list and the games kept once they end: every signed-in user sees every deck of
//! every user, by name and commander, and nothing of the cards; a finished game
//! is saved from the device, listed to the host and the users who sat in it, and deleted by the
//! host or an admin.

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
    /// Puts one printing in the cards table, with an art crop in its data.
    async fn seed_card(&self, id: &str, name: &str) {
        let data = json!({
            "id": id,
            "name": name,
            "layout": "normal",
            "type_line": "Legendary Creature",
            "image_uris": {
                "art_crop": format!("https://cards.scryfall.io/art_crop/{id}.jpg")
            }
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
    }
    /// Puts one card on a deck's commander board.
    async fn seed_commander(&self, deck_id: i64, card: &str) {
        sqlx::query(
            "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
             VALUES (?, 'commander', 1, ?,
                     (SELECT COALESCE(MAX(position), -1) + 1 FROM deck_cards
                      WHERE deck_id = ? AND board = 'commander'))",
        )
        .bind(deck_id)
        .bind(card)
        .bind(deck_id)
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

#[tokio::test]
async fn a_second_user_sees_a_deck_of_the_admin_s_name_and_commander() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;

    // The admin's deck leads with two partners; the first carries the Scryfall art.
    instance
        .seed_card("card-one", "Urza, Lord High Artificer")
        .await;
    instance
        .seed_card("card-two", "Lorthos, the Tidemaker")
        .await;
    let deck = instance
        .new_deck(&admin, "Partner decks", Some("commander"))
        .await;
    instance.seed_commander(deck, "card-one").await;
    instance.seed_commander(deck, "card-two").await;

    // A second, non-admin user reads the same list; every deck of every user is on it.
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let res = instance.send(get("/api/games/decks", Some(&gus))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let decks = list.as_array().unwrap();
    assert_eq!(decks.len(), 1);
    let d = &decks[0];
    assert_eq!(d["user_id"].as_i64().unwrap(), 1);
    assert_eq!(d["username"], "admin");
    assert_eq!(d["deck_id"].as_i64().unwrap(), deck);
    assert_eq!(d["name"], "Partner decks");
    assert_eq!(d["format"], "commander");
    // The commanders sit apart, in board order.
    assert_eq!(
        d["commanders"],
        json!(["Urza, Lord High Artificer", "Lorthos, the Tidemaker"])
    );
    // The lead commander's Scryfall art, as on deck covers today.
    assert_eq!(d["art"], "/img/scryfall/art_crop/card-one.jpg");
    // Exactly the seven fields: nothing of the cards, counts or anything else.
    let mut keys: Vec<&String> = d.as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "art",
            "commanders",
            "deck_id",
            "format",
            "name",
            "user_id",
            "username"
        ]
    );
}

#[tokio::test]
async fn decks_come_by_user_then_name_and_a_deck_without_commanders_has_none() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;

    // The admin's two decks come by name; only "Able" has a commander, on its Scryfall art.
    instance.seed_card("card-lead", "Tymna the Weaver").await;
    let able = instance.new_deck(&admin, "Able", None).await;
    let zed = instance.new_deck(&admin, "Zed", None).await;
    instance.seed_commander(able, "card-lead").await;

    let gus = instance.member(&admin, "gus", &common::password()).await;
    instance.new_deck(&gus, "Gus deck", Some("standard")).await;

    let res = instance.send(get("/api/games/decks", Some(&gus))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let decks = list.as_array().unwrap();
    let names: Vec<&str> = decks.iter().map(|d| d["name"].as_str().unwrap()).collect();
    // By user id first, then by deck name within a user.
    assert_eq!(names, ["Able", "Zed", "Gus deck"]);
    let usernames: Vec<&str> = decks
        .iter()
        .map(|d| d["username"].as_str().unwrap())
        .collect();
    assert_eq!(usernames, ["admin", "admin", "gus"]);
    // Every deck exposes exactly the seven fields, nothing of the cards or counts more.
    for d in decks {
        let mut keys: Vec<&String> = d.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "art",
                "commanders",
                "deck_id",
                "format",
                "name",
                "user_id",
                "username"
            ]
        );
    }

    let able = &decks[0];
    assert_eq!(able["commanders"], json!(["Tymna the Weaver"]));
    assert_eq!(able["art"], "/img/scryfall/art_crop/card-lead.jpg");
    assert!(able["format"].is_null());

    // Gus's own deck has no commanders and keeps its own format.
    let gus_deck = &decks[2];
    assert_eq!(gus_deck["commanders"], json!([]));
    assert!(gus_deck["art"].is_null());
    assert_eq!(gus_deck["format"], "standard");

    // The owner reads the same list as everyone else now: every deck of every user.
    let res = instance.send(get("/api/games/decks", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let decks = list.as_array().unwrap();
    let names: Vec<&str> = decks.iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Able", "Zed", "Gus deck"]);
    // Zed, without commanders, holds none.
    let zed_row = decks
        .iter()
        .find(|d| d["deck_id"].as_i64() == Some(zed))
        .expect("Zed is in the owner's list");
    assert_eq!(zed_row["commanders"], json!([]));
    assert!(zed_row["art"].is_null());
}

/// One seat of a finished game, fresh counters; the user id is optional.
fn seat(user: Option<i64>, guest: bool, name: &str) -> Value {
    json!({
        "user": user,
        "guest": guest,
        "name": name,
        "deck": null,
        "deck_name": null,
        "commanders": [],
        "life": 40,
        "poison": 0,
        "out": false,
    })
}
/// A game id as a device makes them, always the same one for the same name.
fn uuid(name: &str) -> String {
    let hash = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!(
        "00000000-0000-4000-{:04x}-{:012x}",
        hash >> 48,
        hash & 0xffff_ffff_ffff
    )
}
/// A finished game on the Commander format and the two-facing layout.
fn game_body(device_id: &str, winner: Option<i64>, seats: &[Value]) -> String {
    game_with(device_id, "commander", "two-facing", winner, seats)
}
/// A finished game with its format and layout key named, for the refusals that need a bad one.
fn game_with(
    device_id: &str,
    format: &str,
    layout: &str,
    winner: Option<i64>,
    seats: &[Value],
) -> String {
    json!({
        "device_id": device_id,
        "format": format,
        "starting_life": 40,
        "layout": layout,
        "started_at": 1_764_000_000,
        "ended_at": 1_764_003_600,
        "turns": 12,
        "winner": winner,
        "seats": seats,
    })
    .to_string()
}
/// Posts a finished game with a cookie and answers its status.
async fn post_game(instance: &Instance, cookie: &str, body: &str) -> StatusCode {
    instance
        .send(with_cookie(write(Method::POST, "/api/games", body), cookie))
        .await
        .status()
}
/// The id of the user of this name.
async fn user_id(instance: &Instance, username: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
        .bind(username)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}
/// The id of the game this device id saved.
async fn game_id(instance: &Instance, device_id: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM games WHERE device_id = ?")
        .bind(device_id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}
/// Answers these games for the signed-in user through the answer route, and answers its status.
async fn answer_games(
    instance: &Instance,
    cookie: &str,
    games: &[i64],
    accept: bool,
) -> StatusCode {
    instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/games/answer",
                &json!({ "games": games, "accept": accept }).to_string(),
            ),
            cookie,
        ))
        .await
        .status()
}
/// Answers every game the signed-in user waits on in one call, as accepted, and answers its
/// status; the tests about something else accept this way first.
async fn accept_waited(instance: &Instance, cookie: &str) -> StatusCode {
    let res = instance.send(get("/api/games/waiting", Some(cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games: Vec<i64> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_i64().unwrap())
        .collect();
    answer_games(instance, cookie, &games, true).await
}
/// The answer a seat of this user in this device's game holds.
async fn seat_answer(instance: &Instance, device_id: &str, user: i64) -> String {
    sqlx::query_scalar(
        "SELECT gs.answer FROM game_seats gs JOIN games g ON g.id = gs.game
         WHERE g.device_id = ? AND gs.user = ?",
    )
    .bind(device_id)
    .bind(user)
    .fetch_one(&instance.state.db)
    .await
    .unwrap()
}
#[tokio::test]
async fn a_finished_game_is_saved_and_listed() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let body = game_body(
        &uuid("game-one"),
        Some(1),
        &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(saved["id"].as_i64().unwrap(), 1);
    assert_eq!(saved["device_id"], uuid("game-one"));
    assert_eq!(saved["format"], "commander");
    assert_eq!(saved["winner"], json!(1));
    assert_eq!(saved["turns"], 12);
    // The host may delete their own game.
    assert_eq!(saved["can_delete"], true);
    let seats = saved["seats"].as_array().unwrap();
    assert_eq!(seats.len(), 2);
    assert_eq!(seats[0]["name"], "admin");
    assert_eq!(seats[0]["seat"], 0);
    assert_eq!(seats[1]["name"], "Bren");
    // The list shows the game with its seats.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["device_id"], uuid("game-one"));
    assert_eq!(games[0]["seats"].as_array().unwrap().len(), 2);
}
#[tokio::test]
async fn a_seat_records_how_it_went_out() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // One seat forfeits and one goes out by poison; the save and the list answer it.
    let mut forfeited = seat(Some(1), false, "admin");
    forfeited["out"] = json!(true);
    forfeited["out_by"] = json!("forfeit");
    let mut poisoned = seat(None, true, "Bren");
    poisoned["out"] = json!(true);
    poisoned["out_by"] = json!("poison");
    let body = game_body(&uuid("game-out"), None, &[forfeited, poisoned]);
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = saved["seats"].as_array().unwrap();
    assert_eq!(seats[0]["out_by"], json!("forfeit"));
    assert_eq!(seats[1]["out_by"], json!("poison"));
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list[0]["seats"][0]["out_by"], json!("forfeit"));
    assert_eq!(list[0]["seats"][1]["out_by"], json!("poison"));
    // A seat not out answers nothing for how it went out, and a game sent before this was kept
    // (no out_by at all) saves and lists too.
    let body = game_body(
        &uuid("game-plain"),
        None,
        &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(saved["seats"][0]["out_by"], json!(null));
    // A way of going out that is not one of the four is refused.
    let mut bad = seat(Some(1), false, "admin");
    bad["out_by"] = json!("suicide");
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(&uuid("game-bad"), None, &[bad, seat(None, true, "Bren")])
        )
        .await,
        StatusCode::BAD_REQUEST
    );
}
#[tokio::test]
async fn a_seat_keeps_its_counters_and_turn_time_and_the_list_answers_them() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // Dana carries four counters, two of them custom named, and spent 12:40 on her turns.
    let mut dana = seat(Some(1), false, "dana");
    dana["counters"] = json!([
        {"kind": "poison", "name": "", "value": 4},
        {"kind": "tax", "name": "", "value": 2},
        {"kind": "treasure", "name": "", "value": 3},
        {"kind": "custom", "name": "dibs", "value": 2},
    ]);
    dana["time_ms"] = json!(760_000);
    let expected = dana["counters"].clone();
    let body = game_body(
        &uuid("game-counters"),
        Some(0),
        &[dana, seat(None, true, "Bren")],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = saved["seats"].as_array().unwrap();
    assert_eq!(seats[0]["counters"], expected);
    assert_eq!(seats[0]["time_ms"], json!(760_000));
    // The seat sent without any counts none and no time.
    assert_eq!(seats[1]["counters"], json!([]));
    assert_eq!(seats[1]["time_ms"], json!(0));
    // The list answers them too.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list[0]["seats"][0]["counters"], expected);
    assert_eq!(list[0]["seats"][0]["time_ms"], json!(760_000));
}
#[tokio::test]
async fn a_bad_counter_or_turn_time_is_refused() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // A kind that is not one of the known ones.
    let mut bad = seat(Some(1), false, "dana");
    bad["counters"] = json!([{"kind": "horcrux", "name": "", "value": 1}]);
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("game-bad-kind"),
                None,
                &[bad, seat(None, true, "Bren")]
            )
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // More counters than a seat carries.
    let mut many = seat(Some(1), false, "dana");
    many["counters"] = json!(
        (0..17)
            .map(|i| json!({"kind": "treasure", "name": "", "value": i}))
            .collect::<Vec<_>>()
    );
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("game-bad-many"),
                None,
                &[many, seat(None, true, "Bren")]
            )
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // A custom name past its sixteen characters.
    let mut named = seat(Some(1), false, "dana");
    named["counters"] = json!([{"kind": "custom", "name": "a very long counter name", "value": 1}]);
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("game-bad-name"),
                None,
                &[named, seat(None, true, "Bren")]
            )
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // A turn time below zero.
    let mut timed = seat(Some(1), false, "dana");
    timed["time_ms"] = json!(-1);
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("game-bad-time"),
                None,
                &[timed, seat(None, true, "Bren")]
            )
        )
        .await,
        StatusCode::BAD_REQUEST
    );
}
#[tokio::test]
async fn an_older_row_reads_with_the_counters_and_time_defaults() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // A row written before the columns were kept: no counters and no turn time at all, which the
    // columns' defaults stand in for.
    sqlx::query(
        "INSERT INTO games (device_id, host, format, starting_life, layout, started_at, ended_at,
                            turns, winner, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(uuid("game-old"))
    .bind(1i64)
    .bind("commander")
    .bind(40i64)
    .bind("two-facing")
    .bind(1_764_000_000i64)
    .bind(1_764_003_600i64)
    .bind(12i64)
    .bind(Option::<i64>::None)
    .bind(1_764_003_600i64)
    .execute(&instance.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO game_seats (game, seat, user, name, deck, deck_name, commanders,
                                 life, poison, out, out_by)
         VALUES ((SELECT id FROM games WHERE device_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(uuid("game-old"))
    .bind(0i64)
    .bind(Option::<i64>::None)
    .bind("Old timer")
    .bind(Option::<i64>::None)
    .bind(Option::<&str>::None)
    .bind("[]")
    .bind(20i64)
    .bind(0i64)
    .bind(0i64)
    .bind(Option::<&str>::None)
    .execute(&instance.state.db)
    .await
    .unwrap();
    let res = instance.send(get("/api/games", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let seat0 = &list[0]["seats"][0];
    assert_eq!(seat0["name"], "Old timer");
    assert_eq!(seat0["counters"], json!([]));
    assert_eq!(seat0["time_ms"], json!(0));
}
#[tokio::test]
async fn sending_the_same_device_id_again_saves_nothing_new() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let body = game_body(
        &uuid("game-retry"),
        Some(0),
        &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
    );
    let first = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    let first_id = serde_json::from_str::<Value>(&text(first).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    // The retry answers the saved game, the same id.
    let second = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(second.status(), StatusCode::OK);
    let second_id = serde_json::from_str::<Value>(&text(second).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    assert_eq!(first_id, second_id);
    // One game and two seats are stored, not two games.
    let games: i64 = sqlx::query_scalar(r#"SELECT COUNT(*) AS "count!: i64" FROM games"#)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let seats: i64 = sqlx::query_scalar(r#"SELECT COUNT(*) AS "count!: i64" FROM game_seats"#)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!((games, seats), (1, 2));
}
#[tokio::test]
async fn sending_the_same_device_id_again_after_a_discard_leaves_it_discarded() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    let body = game_body(
        &uuid("retry-drop"),
        Some(0),
        &[
            seat(Some(1), false, "admin"),
            seat(Some(gus_id), false, "gus"),
        ],
    );
    assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    let id = game_id(&instance, &uuid("retry-drop")).await;
    // Gus discards the game, and the device sends the same game again.
    assert_eq!(
        answer_games(&instance, &gus, &[id], false).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    // The retry saves nothing new and changes no answer: the seat is still discarded.
    assert_eq!(
        seat_answer(&instance, &uuid("retry-drop"), gus_id).await,
        "discarded"
    );
    let games: i64 = sqlx::query_scalar(r#"SELECT COUNT(*) AS "count!: i64" FROM games"#)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(games, 1);
}
#[tokio::test]
async fn a_user_sees_the_games_they_accepted_and_not_the_ones_they_did_not() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let liam = instance.member(&admin, "liam", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin hosts a game gus sits in; liam neither hosts nor sits.
    let body = game_body(
        &uuid("game-seen"),
        Some(1),
        &[
            seat(Some(1), false, "admin"),
            seat(Some(gus_id), false, "gus"),
        ],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // Gus, who sat in it, sees no game yet: it waits for him, with the host's name.
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let waiting = list.as_array().unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0]["device_id"], uuid("game-seen"));
    assert_eq!(waiting[0]["host"], "admin");
    // Liam, who did not, sees no games and waits on none.
    let res = instance.send(get("/api/games", Some(&liam))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    let res = instance.send(get("/api/games/waiting", Some(&liam))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // Gus accepts, and the game is his to see.
    let id = game_id(&instance, &uuid("game-seen")).await;
    assert_eq!(
        answer_games(&instance, &gus, &[id], true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let gus_games = list.as_array().unwrap();
    assert_eq!(gus_games.len(), 1);
    assert_eq!(gus_games[0]["device_id"], uuid("game-seen"));
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // Liam still sees nothing: what gus answers is gus's alone.
    let res = instance.send(get("/api/games", Some(&liam))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn a_players_game_waits_for_them_and_counts_once_accepted() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin hosts a game gus sits in.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("wait-one"),
                Some(0),
                &[
                    seat(Some(1), false, "admin"),
                    seat(Some(gus_id), false, "gus")
                ]
            ),
        )
        .await,
        StatusCode::OK
    );
    let id = game_id(&instance, &uuid("wait-one")).await;
    // Gus's copy waits: it is in his waiting list with the host's name, not in his history, and
    // his statistics count no games.
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let waiting = list.as_array().unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0]["id"], json!(id));
    assert_eq!(waiting[0]["device_id"], uuid("wait-one"));
    assert_eq!(waiting[0]["host"], "admin");
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    let res = instance.send(get("/api/games/stats", Some(&gus))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["games"], json!(0));
    // The host has it at once, in history and statistics, and waits on nothing.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["games"], json!(1));
    let res = instance.send(get("/api/games/waiting", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // Gus accepts, and the game is his: in his history and statistics, gone from waiting.
    assert_eq!(
        answer_games(&instance, &gus, &[id], true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let res = instance.send(get("/api/games/stats", Some(&gus))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["games"], json!(1));
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn a_discarded_game_never_counts_for_the_one_who_discarded_it() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("drop-one"),
                Some(0),
                &[
                    seat(Some(1), false, "admin"),
                    seat(Some(gus_id), false, "gus")
                ]
            ),
        )
        .await,
        StatusCode::OK
    );
    let id = game_id(&instance, &uuid("drop-one")).await;
    // Gus discards it, and it is in neither his history nor his waiting, and his statistics
    // count no games.
    assert_eq!(
        answer_games(&instance, &gus, &[id], false).await,
        StatusCode::NO_CONTENT
    );
    for path in ["/api/games", "/api/games/waiting"] {
        let res = instance.send(get(path, Some(&gus))).await;
        let list: Value = serde_json::from_str(&text(res).await).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 0, "{path}");
    }
    let res = instance.send(get("/api/games/stats", Some(&gus))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["games"], json!(0));
    // The host still has it, with gus's name on the seat.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    let the_seats = games[0]["seats"].as_array().unwrap();
    assert!(
        the_seats
            .iter()
            .any(|s| s["name"] == "gus" && s["user"] == json!(gus_id))
    );
    // A later accept does not bring it back: a discarded game never answers again.
    assert_eq!(
        answer_games(&instance, &gus, &[id], true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    assert_eq!(
        seat_answer(&instance, &uuid("drop-one"), gus_id).await,
        "discarded"
    );
}
#[tokio::test]
async fn two_games_are_answered_in_one_call_and_no_one_else_answers_for_a_player() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let liam = instance.member(&admin, "liam", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin hosts two games gus sits in; liam sits in neither.
    for device in [uuid("two-1"), uuid("two-2")] {
        assert_eq!(
            post_game(
                &instance,
                &admin,
                &game_body(
                    &device,
                    Some(0),
                    &[
                        seat(Some(1), false, "admin"),
                        seat(Some(gus_id), false, "gus")
                    ]
                ),
            )
            .await,
            StatusCode::OK
        );
    }
    let ids = [
        game_id(&instance, &uuid("two-1")).await,
        game_id(&instance, &uuid("two-2")).await,
    ];
    // Liam, who does not sit, answers both for gus with an unknown game among them: 204 all the
    // same, and both seats stay waiting.
    assert_eq!(
        answer_games(&instance, &liam, &[ids[0], ids[1], 9_999], true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);
    // The admin gets no extra say here: the same answer, and the same nothing.
    assert_eq!(
        answer_games(&instance, &admin, &ids, true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);
    // Gus answers both in one call, and they are his.
    assert_eq!(
        answer_games(&instance, &gus, &ids, true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);
    let res = instance.send(get("/api/games/waiting", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn the_host_deletes_their_game_and_others_are_told_it_does_not_exist() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let liam = instance.member(&admin, "liam", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    let body = game_body(
        &uuid("game-del"),
        Some(1),
        &[
            seat(Some(1), false, "admin"),
            seat(Some(gus_id), false, "gus"),
        ],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    let id = serde_json::from_str::<Value>(&text(res).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    // Liam neither hosts it nor is an admin: the game answers as if it did not exist.
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/games/{id}"), ""),
            &liam,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    // It is still there for the host.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    // The host deletes it.
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/games/{id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // Gus, who sat in it, no longer sees it.
    let res = instance.send(get("/api/games", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn an_admin_deletes_a_game_they_do_not_host() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // Gus hosts a game he sits in; the admin neither hosts nor sits.
    let body = game_body(
        &uuid("game-admin"),
        Some(0),
        &[
            seat(Some(gus_id), false, "gus"),
            seat(Some(1), false, "admin"),
        ],
    );
    let res = instance
        .send(with_cookie(write(Method::POST, "/api/games", &body), &gus))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let id = serde_json::from_str::<Value>(&text(res).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/games/{id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}
#[tokio::test]
async fn a_bad_game_is_refused() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // Gus only needs to exist; the admin is the one who saves the games here.
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    let two = [
        seat(Some(1), false, "admin"),
        seat(Some(gus_id), false, "gus"),
    ];
    // One seat is too few.
    assert_eq!(
        post_game(&instance, &admin, &game_body(&uuid("b1"), None, &two[..1])).await,
        StatusCode::BAD_REQUEST
    );
    // Seven seats are too many.
    let seven: Vec<Value> = (0..7)
        .map(|i| seat(Some(1), false, &format!("p{i}")))
        .collect();
    assert_eq!(
        post_game(&instance, &admin, &game_body(&uuid("b2"), None, &seven)).await,
        StatusCode::BAD_REQUEST
    );
    // An unknown format.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_with(&uuid("b3"), "legacy", "two-facing", None, &two)
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // An unknown layout key.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_with(&uuid("b4"), "commander", "nine-sides", None, &two)
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // A winner that is not a seat at this table.
    assert_eq!(
        post_game(&instance, &admin, &game_body(&uuid("b5"), Some(5), &two)).await,
        StatusCode::BAD_REQUEST
    );
    // An empty name.
    let blank = [
        seat(Some(1), false, "admin"),
        seat(Some(gus_id), false, "   "),
    ];
    assert_eq!(
        post_game(&instance, &admin, &game_body(&uuid("b6"), None, &blank)).await,
        StatusCode::BAD_REQUEST
    );
    // Nothing was saved by any refusal.
    let games: i64 = sqlx::query_scalar(r#"SELECT COUNT(*) AS "count!: i64" FROM games"#)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(games, 0);
}
#[tokio::test]
async fn a_game_naming_something_deleted_is_kept_with_that_id_nothing() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin owns a deck; the deck and gus are both deleted while the game is
    // still being played.
    let deck = instance
        .new_deck(&admin, "Doomed deck", Some("commander"))
        .await;
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, &format!("/api/decks/{deck}"), ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, &format!("/api/users/{gus_id}"), ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    // The finished game still names both; it is saved, and each gone id is stored as nothing
    // while the names and the deck name stay.
    let body = game_body(
        &uuid("game-deleted"),
        Some(0),
        &[
            json!({
                "user": 1, "name": "admin",
                "deck": deck, "deck_name": "Doomed deck", "commanders": [],
                "life": 40, "poison": 0, "out": false,
            }),
            json!({
                "user": gus_id, "name": "gus",
                "deck": null, "deck_name": null, "commanders": [],
                "life": 5, "poison": 0, "out": false,
            }),
            json!({
                "user": null, "player": 7, "name": "Bren",
                "deck": null, "deck_name": null, "commanders": [],
                "life": 0, "poison": 10, "out": true,
            }),
        ],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = saved["seats"].as_array().unwrap();
    // The admin's seat: the deck is gone, so its id is nothing, but the deck name stays and the
    // user that still exists is kept.
    let admin_seat = seats.iter().find(|s| s["name"] == "admin").unwrap();
    assert!(admin_seat["deck"].is_null());
    assert_eq!(admin_seat["deck_name"], "Doomed deck");
    assert_eq!(admin_seat["user"], 1);
    // Gus's seat: the user is gone, so its id is nothing, but the name stays.
    let gus_seat = seats.iter().find(|s| s["name"] == "gus").unwrap();
    assert!(gus_seat["user"].is_null());
    assert_eq!(gus_seat["name"], "gus");
    // Bren's seat, sent as devices named a guest while guests were saved players: the name stays.
    let bren_seat = seats.iter().find(|s| s["name"] == "Bren").unwrap();
    assert_eq!(bren_seat["name"], "Bren");
}
#[tokio::test]
async fn a_seat_names_any_existing_deck_and_saves_without_one_gone() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // Gus's deck: any seat may borrow it.
    let borrowed = instance.new_deck(&gus, "Borrowed", None).await;
    // The admin's own deck, created before the other goes, so no id is reused.
    let own = instance.new_deck(&admin, "Own", None).await;
    // An admin deck that goes away before the game is saved; a seat that named it loses it.
    let lapsed = instance.new_deck(&admin, "Lapsed", None).await;
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/decks/{lapsed}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);

    let body = game_body(
        &uuid("game-borrow"),
        Some(0),
        &[
            json!({
                "user": 1, "name": "admin",
                "deck": own, "deck_name": "Own", "commanders": [],
                "life": 40, "poison": 0, "out": false,
            }),
            json!({
                "user": null, "guest": true, "name": "Bren",
                "deck": borrowed, "deck_name": "Borrowed", "commanders": [],
                "life": 40, "poison": 0, "out": false,
            }),
            json!({
                "user": gus_id, "name": "gus",
                "deck": lapsed, "deck_name": "Lapsed", "commanders": [],
                "life": 40, "poison": 0, "out": false,
            }),
        ],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = saved["seats"].as_array().unwrap();
    // The admin's seat keeps its own deck.
    let admin_seat = seats.iter().find(|s| s["name"] == "admin").unwrap();
    assert_eq!(admin_seat["deck"], own);
    // The guest seat keeps the deck it borrowed.
    let bren_seat = seats.iter().find(|s| s["name"] == "Bren").unwrap();
    assert_eq!(bren_seat["deck"], borrowed);
    // Gus's seat named the admin's deck that went away: the id drops, and
    // the names stay, as for a deleted deck.
    let gus_seat = seats.iter().find(|s| s["name"] == "gus").unwrap();
    assert!(gus_seat["deck"].is_null());
    assert_eq!(gus_seat["name"], "gus");
    assert_eq!(gus_seat["deck_name"], "Lapsed");
}
#[tokio::test]
async fn a_deleted_users_game_seat_keeps_its_name() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // Gus only needs to exist; the admin hosts and deletes the game.
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin hosts a game gus sits in.
    let body = game_body(
        &uuid("game-gone"),
        Some(0),
        &[
            seat(Some(1), false, "admin"),
            seat(Some(gus_id), false, "gus"),
        ],
    );
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/games", &body),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // The admin deletes gus; the delete still works with the new keys.
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/users/{gus_id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    // The hosted game stays, and gus's seat keeps its name with its user gone to nothing.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["device_id"], uuid("game-gone"));
    let gus_seat = games[0]["seats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "gus")
        .expect("gus's seat stays");
    assert_eq!(gus_seat["name"], "gus");
    assert!(gus_seat["user"].is_null());
}
/// One seat with its deck and commanders as they were, for the statistics tests.
fn seat_with(
    user: Option<i64>,
    guest: bool,
    name: &str,
    deck: Option<i64>,
    deck_name: Option<&str>,
    commanders: &[&str],
) -> Value {
    json!({
        "user": user,
        "guest": guest,
        "name": name,
        "deck": deck,
        "deck_name": deck_name,
        "commanders": commanders,
        "life": 40,
        "poison": 0,
        "out": false,
    })
}
#[tokio::test]
async fn the_statistics_count_wins_losses_and_draws_and_break_them_down() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    let deck = instance
        .new_deck(&admin, "Stat deck", Some("commander"))
        .await;
    // One win with the admin's deck and commander, one loss to Bren, one draw with gus.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("stat-win"),
                Some(0),
                &[
                    seat_with(
                        Some(1),
                        false,
                        "admin",
                        Some(deck),
                        Some("Stat deck"),
                        &["Urza"]
                    ),
                    seat_with(Some(gus_id), false, "gus", None, None, &[]),
                ],
            ),
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("stat-loss"),
                Some(1),
                &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
            ),
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("stat-draw"),
                None,
                &[
                    seat(Some(1), false, "admin"),
                    seat(Some(gus_id), false, "gus")
                ],
            ),
        )
        .await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["games"], json!(3));
    assert_eq!(stats["wins"], json!(1));
    assert_eq!(stats["draws"], json!(1));
    // By deck: the name as it was, with its games, wins, no art and the format of its newest game.
    assert_eq!(
        stats["by_deck"],
        json!([{ "name": "Stat deck", "games": 1, "wins": 1, "art": null, "format": "commander" }])
    );
    assert_eq!(
        stats["by_commander"],
        json!([{ "name": "Urza", "games": 1, "wins": 1, "art": null, "format": null }])
    );
    // The opponents by the games together: gus twice, the admin winning one of them; Bren once,
    // the game Bren won.
    assert_eq!(
        stats["opponents"],
        json!([
            { "name": "gus", "games": 2, "my_wins": 1, "their_wins": 0, "art": null },
            { "name": "Bren", "games": 1, "my_wins": 0, "their_wins": 1, "art": null },
        ])
    );
    // All three games ended in the same month, an hour long and twelve turns.
    assert_eq!(
        stats["by_month"],
        json!([{ "month": "2025-11", "games": 3, "wins": 1 }])
    );
    assert_eq!(stats["average_minutes"], json!(60));
    assert_eq!(stats["average_turns"], json!(12));
    // No game was sent with the seat it started from, so the started figure counts none.
    assert_eq!(stats["first"], json!({ "games": 0, "wins": 0 }));
    // No seat went out in a game this user did not win.
    assert_eq!(
        stats["out_by"],
        json!({ "life": 0, "poison": 0, "damage": 0, "forfeit": 0, "unknown": 0 })
    );
    // Gus accepts the two games he sits in, and they count for him.
    assert_eq!(accept_waited(&instance, &gus).await, StatusCode::NO_CONTENT);
    // Gus's own statistics: the two games he sat in, one drawn, none won.
    let res = instance.send(get("/api/games/stats", Some(&gus))).await;
    let gus_stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(gus_stats["games"], json!(2));
    assert_eq!(gus_stats["wins"], json!(0));
    assert_eq!(gus_stats["draws"], json!(1));
}
/// A finished game with its moments, turns and starting seat named, for the statistics figures
/// that need games apart from one another.
fn game_at(
    device_id: &str,
    winner: Option<i64>,
    started_at: i64,
    ended_at: i64,
    turns: i64,
    first_seat: Option<i64>,
    seats: &[Value],
) -> String {
    json!({
        "device_id": uuid(device_id),
        "format": "commander",
        "starting_life": 40,
        "layout": "two-facing",
        "started_at": started_at,
        "ended_at": ended_at,
        "turns": turns,
        "winner": winner,
        "first_seat": first_seat,
        "seats": seats,
    })
    .to_string()
}
/// 2025-10-31T12:00:00Z, and the moments a day apart from it.
const OCT_31: i64 = 1_761_912_000;
#[tokio::test]
async fn the_months_and_the_run_count_over_the_games_as_they_ended() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // Two wins, the last one over the month's turn, then a draw and a loss: the months split at
    // the boundary and the run is the loss, the draw having ended the wins before it.
    for (device_id, ended, winner) in [
        ("month-1", OCT_31, Some(0)),
        ("month-2", OCT_31 + 86_400, Some(0)),
        ("month-3", OCT_31 + 2 * 86_400, None),
        ("month-4", OCT_31 + 3 * 86_400, Some(1)),
    ] {
        let body = game_at(
            device_id,
            winner,
            ended - 3_600,
            ended,
            10,
            None,
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        );
        assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        stats["by_month"],
        json!([
            { "month": "2025-10", "games": 1, "wins": 1 },
            { "month": "2025-11", "games": 3, "wins": 1 },
        ])
    );
    // The newest game is the loss: the run is one loss, the draw before it having ended the wins.
    assert_eq!(stats["streak"], json!({ "kind": "loss", "count": 1 }));
    // Gus accepts the four games he sits in, and his own statistics read them.
    assert_eq!(accept_waited(&instance, &gus).await, StatusCode::NO_CONTENT);
    // Gus sits the last game too, and for him the newest is a win.
    let res = instance.send(get("/api/games/stats", Some(&gus))).await;
    let gus_stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(gus_stats["streak"], json!({ "kind": "win", "count": 1 }));
}
#[tokio::test]
async fn january_and_february_count_in_their_own_year() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // Four moments: the last of 2024, the first of 2025, the last of February and the first of
    // March. Each game counts in the month it ended in; January and February stay in their own
    // year, not the one before.
    for (device_id, ended) in [
        ("year-1", 1_735_689_599),
        ("year-2", 1_735_689_600),
        ("year-3", 1_740_700_800),
        ("year-4", 1_740_787_200),
    ] {
        let body = game_at(
            device_id,
            Some(0),
            ended - 3_600,
            ended,
            10,
            None,
            &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
        );
        assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        stats["by_month"],
        json!([
            { "month": "2024-12", "games": 1, "wins": 1 },
            { "month": "2025-01", "games": 1, "wins": 1 },
            { "month": "2025-02", "games": 1, "wins": 1 },
            { "month": "2025-03", "games": 1, "wins": 1 },
        ])
    );
}
#[tokio::test]
async fn a_newest_game_drawn_leaves_no_run() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    for (device_id, ended, winner) in [("run-1", OCT_31, Some(0)), ("run-2", OCT_31 + 86_400, None)]
    {
        let body = game_at(
            device_id,
            winner,
            ended - 3_600,
            ended,
            10,
            None,
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        );
        assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert!(stats["streak"].is_null());
}
#[tokio::test]
async fn the_started_figure_counts_the_games_with_a_first_seat_alone() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin starts and wins the first; the second is started by gus and lost; the third was
    // sent without a first seat and is left out of the figure.
    let bodies = [
        game_at(
            "first-1",
            Some(0),
            OCT_31,
            OCT_31 + 3_600,
            10,
            Some(0),
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        ),
        game_at(
            "first-2",
            Some(1),
            OCT_31 + 86_400,
            OCT_31 + 86_400 + 3_600,
            10,
            Some(1),
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        ),
        game_at(
            "first-3",
            Some(0),
            OCT_31 + 2 * 86_400,
            OCT_31 + 2 * 86_400 + 3_600,
            10,
            None,
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        ),
    ];
    for body in &bodies {
        assert_eq!(post_game(&instance, &admin, body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    // One started game, and the win in it; the game without a first seat is not counted.
    assert_eq!(stats["first"], json!({ "games": 1, "wins": 1 }));
    // A first seat that is not a seat at this table is refused.
    let bad = game_at(
        "first-bad",
        None,
        OCT_31,
        OCT_31 + 3_600,
        10,
        Some(5),
        &[
            seat(Some(1), false, "admin"),
            seat(Some(gus_id), false, "gus"),
        ],
    );
    assert_eq!(
        post_game(&instance, &admin, &bad).await,
        StatusCode::BAD_REQUEST
    );
}
#[tokio::test]
async fn the_out_by_figure_counts_the_ways_and_the_older_games_as_unknown() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin goes out by poison, by life, by forfeit in a drawn game, and by nothing kept at
    // all (an older game); gus wins each.
    let mut poisoned = seat(Some(1), false, "admin");
    poisoned["out"] = json!(true);
    poisoned["out_by"] = json!("poison");
    let mut dropped = seat(Some(1), false, "admin");
    dropped["out"] = json!(true);
    dropped["out_by"] = json!("life");
    let mut forfeited = seat(Some(1), false, "admin");
    forfeited["out"] = json!(true);
    forfeited["out_by"] = json!("forfeit");
    let mut older = seat(Some(1), false, "admin");
    older["out"] = json!(true);
    let games: [(&str, Option<i64>, Value); 4] = [
        ("out-1", Some(1), poisoned),
        ("out-2", Some(1), dropped),
        ("out-3", None, forfeited),
        ("out-4", Some(1), older),
    ];
    for (i, (device_id, winner, admin_seat)) in games.into_iter().enumerate() {
        let ended = OCT_31 + i64::try_from(i).unwrap() * 86_400;
        let body = game_at(
            device_id,
            winner,
            ended - 3_600,
            ended,
            10,
            None,
            &[admin_seat, seat(Some(gus_id), false, "gus")],
        );
        assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    // The four ways and the older game with nothing kept; a seat not out counts nowhere.
    assert_eq!(
        stats["out_by"],
        json!({ "life": 1, "poison": 1, "damage": 0, "forfeit": 1, "unknown": 1 })
    );
}
#[tokio::test]
async fn the_head_to_head_figures_count_both_ways_and_the_partners_apart() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin wins against Bren and loses to gus.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("h2h-1"),
                Some(0),
                &[seat(Some(1), false, "admin"), seat(None, true, "Bren")]
            ),
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("h2h-2"),
                Some(1),
                &[
                    seat(Some(1), false, "admin"),
                    seat(Some(gus_id), false, "gus")
                ]
            ),
        )
        .await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        stats["opponents"],
        json!([
            { "name": "Bren", "games": 1, "my_wins": 1, "their_wins": 0, "art": null },
            { "name": "gus", "games": 1, "my_wins": 0, "their_wins": 1, "art": null },
        ])
    );
    // Bren leads with partners: each of the two is faced in its own right, and the seat's win
    // counts for both of them.
    let mut paired = seat(None, true, "Bren");
    paired["commanders"] = json!(["Urza", "Lorthos"]);
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("h2h-3"),
                Some(1),
                &[seat(Some(1), false, "admin"), paired]
            ),
        )
        .await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        stats["against_commanders"],
        json!([
            { "name": "Lorthos", "games": 1, "my_wins": 0, "their_wins": 1, "art": null },
            { "name": "Urza", "games": 1, "my_wins": 0, "their_wins": 1, "art": null },
        ])
    );
}
/// A finished game of this format, won by its first seat and ended at this moment, with these
/// seats, for the figures that need the games apart from one another.
fn game_form_at(device_id: &str, format: &str, ended_at: i64, seats: &[Value]) -> String {
    json!({
        "device_id": uuid(device_id),
        "format": format,
        "starting_life": 40,
        "layout": "two-facing",
        "started_at": ended_at - 3_600,
        "ended_at": ended_at,
        "turns": 12,
        "winner": 0,
        "seats": seats,
    })
    .to_string()
}
#[tokio::test]
async fn the_rows_carry_the_commanders_art_and_the_decks_newest_format() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    let deck = instance
        .new_deck(&admin, "Stat deck", Some("commander"))
        .await;
    // Cards kept with an art crop: one known by its whole name, one two-faced ("Front // Back")
    // known by its front face, and one whose own name holds " and ".
    instance.seed_card("urza", "Urza").await;
    instance.seed_card("teyo", "Teyo // Vial").await;
    instance.seed_card("kjeld", "Kjeld and Vyn").await;
    // Four games with the same deck: partners, then a commander not in the cards table, then one
    // whose name holds " and ", then the two-faced card by its front face alone; the deck's newest
    // game is of the last format played.
    for (device_id, format, ended_at, commanders) in [
        ("art-1", "commander", OCT_31, &["Urza", "Teyo"][..]),
        ("art-2", "standard", OCT_31 + 86_400, &["Commonroot"][..]),
        (
            "art-3",
            "standard",
            OCT_31 + 2 * 86_400,
            &["Kjeld and Vyn"][..],
        ),
        ("art-4", "standard", OCT_31 + 3 * 86_400, &["Teyo"][..]),
    ] {
        let body = game_form_at(
            device_id,
            format,
            ended_at,
            &[
                seat_with(
                    Some(1),
                    false,
                    "admin",
                    Some(deck),
                    Some("Stat deck"),
                    commanders,
                ),
                seat(Some(gus_id), false, "gus"),
            ],
        );
        assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    // The deck has no art; its format is the one its newest game was played in.
    assert_eq!(
        stats["by_deck"],
        json!([{
            "name": "Stat deck",
            "games": 4,
            "wins": 4,
            "art": null,
            "format": "standard"
        }])
    );
    // The commanders' names as they were at the table: partners joined, a name that holds
    // " and " kept whole; the art is the first commander's card, by its whole name or its front
    // face, and a card not kept has none.
    assert_eq!(
        stats["by_commander"],
        json!([
            { "name": "Commonroot", "games": 1, "wins": 1, "art": null, "format": null },
            {
                "name": "Kjeld and Vyn",
                "games": 1,
                "wins": 1,
                "art": "/img/scryfall/art_crop/kjeld.jpg",
                "format": null
            },
            {
                "name": "Teyo",
                "games": 1,
                "wins": 1,
                "art": "/img/scryfall/art_crop/teyo.jpg",
                "format": null
            },
            {
                "name": "Urza and Teyo",
                "games": 1,
                "wins": 1,
                "art": "/img/scryfall/art_crop/urza.jpg",
                "format": null
            },
        ])
    );
    // An opponent's line carries no art.
    assert_eq!(
        stats["opponents"],
        json!([{ "name": "gus", "games": 4, "my_wins": 4, "their_wins": 0, "art": null }])
    );
}
#[tokio::test]
async fn the_averages_round_to_the_whole_minute_and_turn() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // One game of an hour and ten turns, one of ninety minutes and fifteen: the averages are
    // seventy-five minutes and thirteen turns (twelve and a half, rounded up).
    let bodies = [
        game_at(
            "avg-1",
            Some(0),
            OCT_31,
            OCT_31 + 3_600,
            10,
            None,
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        ),
        game_at(
            "avg-2",
            Some(0),
            OCT_31 + 86_400,
            OCT_31 + 86_400 + 5_400,
            15,
            None,
            &[
                seat(Some(1), false, "admin"),
                seat(Some(gus_id), false, "gus"),
            ],
        ),
    ];
    for body in &bodies {
        assert_eq!(post_game(&instance, &admin, body).await, StatusCode::OK);
    }
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(stats["average_minutes"], json!(75));
    assert_eq!(stats["average_turns"], json!(13));
}
#[tokio::test]
async fn a_decks_record_is_the_owners_alone() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let deck = instance
        .new_deck(&admin, "Recorded", Some("commander"))
        .await;
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("record-one"),
                Some(0),
                &[
                    seat_with(Some(1), false, "admin", Some(deck), Some("Recorded"), &[]),
                    seat(None, false, "Bren"),
                ],
            ),
        )
        .await,
        StatusCode::OK
    );
    // The owner reads the deck's record: one game, one won.
    let res = instance
        .send(get(&format!("/api/decks/{deck}/record"), Some(&admin)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let record: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(record, json!({ "games": 1, "wins": 1 }));
    // Another user is answered as if the deck did not exist, as the deck itself is.
    let res = instance
        .send(get(&format!("/api/decks/{deck}/record"), Some(&gus)))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    // An unknown deck is answered the same.
    let res = instance
        .send(get("/api/decks/999/record", Some(&admin)))
        .await;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}
#[tokio::test]
async fn a_decks_record_counts_a_players_seat_once_accepted_and_a_guests_at_once() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let gus_id = user_id(&instance, "gus").await;
    // Gus owns the deck, and a guest seat may name it too.
    let deck = instance.new_deck(&gus, "Awaited", Some("commander")).await;
    // The admin hosts a game where gus and a guest both play the deck, and gus's seat wins.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("record-wait"),
                Some(1),
                &[
                    seat_with(Some(1), false, "admin", None, None, &[]),
                    seat_with(Some(gus_id), false, "gus", Some(deck), Some("Awaited"), &[]),
                    seat_with(None, true, "Bren", Some(deck), Some("Awaited"), &[]),
                ]
            ),
        )
        .await,
        StatusCode::OK
    );
    // The guest's seat counts at once: one game, and its win is gus's, still unaccepted.
    let res = instance
        .send(get(&format!("/api/decks/{deck}/record"), Some(&gus)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let record: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(record, json!({ "games": 1, "wins": 0 }));
    // Once gus accepts his seat, the game and its win count.
    let id = game_id(&instance, &uuid("record-wait")).await;
    assert_eq!(
        answer_games(&instance, &gus, &[id], true).await,
        StatusCode::NO_CONTENT
    );
    let res = instance
        .send(get(&format!("/api/decks/{deck}/record"), Some(&gus)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let record: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(record, json!({ "games": 2, "wins": 1 }));
}
#[tokio::test]
async fn a_games_id_answers_its_delete_alone_and_not_the_history() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let body = game_body(
        &uuid("game-id-route"),
        Some(0),
        &[seat(Some(1), false, "admin"), seat(None, true, "Bren")],
    );
    assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    // A game's id is its route to delete by: a GET there is not the history.
    let res = instance.send(get("/api/games/1", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    // The delete still works.
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, "/api/games/1", ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

/// One seat of a live game as the device sends it: who sits it, the name, and the counters the
/// summary shows. The rest of the seat is kept in the stored state as sent.
fn live_seat(who: &Value, name: &str) -> Value {
    json!({
        "who": who,
        "name": name,
        "colour": "slate",
        "art": null,
        "deck": null,
        "commanders": [],
        "life": 40,
        "poison": 0,
        "tax": [],
        "out": false,
        "out_by": null,
        "mana": { "W": 0, "U": 0, "B": 0, "R": 0, "G": 0, "C": 0 },
        "damage": [],
    })
}
/// A seat of a live game named as an account user.
fn live_user_seat(user: i64, name: &str) -> Value {
    live_seat(&json!({ "kind": "user", "id": user }), name)
}
/// A live game's state as the device sends it, with the given seats.
fn live_body(device_id: &str, seats: &[Value]) -> String {
    json!({
        "id": device_id,
        "format": "commander",
        "starting_life": 40,
        "layout": "two-facing",
        "started_at": 1_764_000_000_000i64,
        "turn": 1,
        "active": 0,
        "first": 0,
        "monarch": null,
        "initiative": null,
        "seats": seats,
        "history": [],
    })
    .to_string()
}
/// The two seats a live game in these tests is seated with: the admin and Bren.
fn live_pair(admin_id: i64, bren_id: i64) -> Vec<Value> {
    vec![
        live_user_seat(admin_id, "admin"),
        live_user_seat(bren_id, "Bren"),
    ]
}
async fn put_live(instance: &Instance, cookie: &str, device_id: &str, body: &str) -> StatusCode {
    instance
        .send(with_cookie(
            write(Method::PUT, &format!("/api/games/live/{device_id}"), body),
            cookie,
        ))
        .await
        .status()
}
/// Puts a live state with a query string, answering the whole response.
async fn put_live_at(
    instance: &Instance,
    cookie: &str,
    device_id: &str,
    query: &str,
    body: &str,
) -> axum::response::Response {
    instance
        .send(with_cookie(
            write(
                Method::PUT,
                &format!("/api/games/live/{device_id}{query}"),
                body,
            ),
            cookie,
        ))
        .await
}
/// The moment the kept state of this device is kept under.
async fn kept_at(instance: &Instance, device_id: &str) -> i64 {
    sqlx::query_scalar("SELECT updated_at FROM live_games WHERE device_id = ?")
        .bind(device_id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}
/// The kept state as the host's read answers it, with the moment it answers in the state's own
/// `updated_at` field.
async fn kept_state(instance: &Instance, cookie: &str, device_id: &str) -> (Value, String) {
    let res = instance
        .send(get(&format!("/api/games/live/{device_id}"), Some(cookie)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let value: Value = serde_json::from_str(&text(res).await).unwrap();
    let moment = value["updated_at"].as_i64().unwrap().to_string();
    (value, moment)
}
async fn get_live_status(instance: &Instance, cookie: &str, device_id: &str) -> StatusCode {
    instance
        .send(get(&format!("/api/games/live/{device_id}"), Some(cookie)))
        .await
        .status()
}
async fn watch_status(instance: &Instance, cookie: Option<&str>, device_id: &str) -> StatusCode {
    instance
        .send(get(&format!("/api/games/live/{device_id}/watch"), cookie))
        .await
        .status()
}
async fn delete_live(instance: &Instance, cookie: &str, device_id: &str) -> StatusCode {
    instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/games/live/{device_id}"), ""),
            cookie,
        ))
        .await
        .status()
}
/// Puts a live state that must be refused, with the 400 it should answer.
async fn assert_refused(instance: &Instance, cookie: &str, device_id: &str, body: &str) {
    assert_eq!(
        put_live(instance, cookie, device_id, body).await,
        StatusCode::BAD_REQUEST,
        "the state should be refused"
    );
}
/// Ends a live game through the end endpoint, with the winner it asks for.
async fn end_live(
    instance: &Instance,
    cookie: &str,
    device_id: &str,
    winner: Option<i64>,
) -> axum::response::Response {
    instance
        .send(with_cookie(
            write(
                Method::POST,
                &format!("/api/games/live/{device_id}/end"),
                &json!({ "winner": winner }).to_string(),
            ),
            cookie,
        ))
        .await
}
#[tokio::test]
async fn a_live_game_is_listed_as_a_summary_for_the_host_and_a_seated_user() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-one"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-one"), &body).await,
        StatusCode::OK
    );
    // The host sees it, with is_host, and the summary and its seats but never the full state.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["device_id"], uuid("live-one"));
    assert_eq!(games[0]["host"], "admin");
    assert_eq!(games[0]["format"], "commander");
    assert_eq!(games[0]["turn"], 1);
    assert_eq!(games[0]["active"], 0);
    assert_eq!(games[0]["stalled"], false);
    assert_eq!(games[0]["is_host"], true);
    assert_eq!(games[0]["seated"], true);
    let seats = games[0]["seats"].as_array().unwrap();
    assert_eq!(seats.len(), 2);
    assert_eq!(seats[0]["name"], "admin");
    assert_eq!(seats[0]["life"], 40);
    assert_eq!(seats[0]["out"], false);
    assert_eq!(seats[0]["colour"], "slate");
    assert!(seats[0]["art"].is_null());
    // The summary never carries the full state.
    assert!(games[0].get("state").is_none());
    assert!(games[0].get("history").is_none());
    // The seated user sees it too, not as host.
    let res = instance.send(get("/api/games/live", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["is_host"], false);
    assert_eq!(list[0]["host"], "admin");
    // The seated user sees it too, and sits a seat of it.
    assert_eq!(list[0]["seated"], true);
    assert!(list[0].get("state").is_none());
}
#[tokio::test]
async fn a_live_seat_carries_its_users_games_and_wins() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    instance.member(&admin, "gus", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let gus_id = user_id(&instance, "gus").await;
    // One saved game admin won: admin holds a game and a win, Bren a game and no win.
    let saved = game_body(
        &uuid("saved-one"),
        Some(0),
        &[
            seat(Some(admin_id), false, "admin"),
            seat(Some(bren_id), false, "Bren"),
        ],
    );
    assert_eq!(post_game(&instance, &admin, &saved).await, StatusCode::OK);
    // Bren's seat of the saved game waits for him; it counts once he accepts it.
    assert_eq!(
        answer_games(
            &instance,
            &bren,
            &[game_id(&instance, &uuid("saved-one")).await],
            true
        )
        .await,
        StatusCode::NO_CONTENT
    );
    // A live game with a seat for each: the two users with records, a user with none, a guest and
    // an unclaimed seat.
    let body = live_body(
        &uuid("live-rec"),
        &[
            live_user_seat(admin_id, "admin"),
            live_user_seat(bren_id, "Bren"),
            live_user_seat(gus_id, "Gus"),
            live_seat(&json!({ "kind": "guest" }), "Gene"),
            live_seat(&Value::Null, "Nobody"),
        ],
    );
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-rec"), &body).await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = list[0]["seats"].as_array().unwrap();
    // The admin's own record: one game, one win.
    assert_eq!(seats[0]["games"], json!(1));
    assert_eq!(seats[0]["wins"], json!(1));
    // Bren's accepted seat counts the game too, won by none of his seats.
    assert_eq!(seats[1]["games"], json!(1));
    assert_eq!(seats[1]["wins"], json!(0));
    // A user with no saved games carries nothing, and never a zero.
    assert!(seats[2]["games"].is_null());
    assert!(seats[2]["wins"].is_null());
    // A guest and an unclaimed seat carry nothing either.
    assert!(seats[3]["games"].is_null());
    assert!(seats[4]["games"].is_null());
}
#[tokio::test]
async fn a_user_who_does_not_sit_sees_a_live_game_as_a_summary() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let gus_password = common::password();
    instance.member(&admin, "gus", &gus_password).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-one"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-one"), &body).await,
        StatusCode::OK
    );
    // The host sees it, as ever.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    // A user who does not sit sees the game too, with no part in it: not host, not seated, and
    // not able to close it.
    let gus = instance.sign_in_as("gus", &gus_password).await;
    let res = instance.send(get("/api/games/live", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["device_id"], uuid("live-one"));
    assert_eq!(games[0]["is_host"], false);
    assert_eq!(games[0]["seated"], false);
    assert_eq!(games[0]["can_close"], false);
    // Nor may the outsider put, read the full state, delete or end it: all are answered as if
    // the game did not exist.
    assert_eq!(
        put_live(&instance, &gus, &uuid("live-one"), &body).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get_live_status(&instance, &gus, &uuid("live-one")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        delete_live(&instance, &gus, &uuid("live-one")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        end_live(&instance, &gus, &uuid("live-one"), Some(0))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // Bren, seated, sees it too: not as host, and not able to close it.
    let res = instance.send(get("/api/games/live", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["is_host"], false);
    assert_eq!(list[0]["seated"], true);
    assert_eq!(list[0]["can_close"], false);
}
#[tokio::test]
async fn another_user_cannot_put_read_or_delete_the_hosts_live_game() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-one"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-one"), &body).await,
        StatusCode::OK
    );
    // Bren is seated but not the host: a put, a read of the full state and a delete are all
    // answered as if the game were not his.
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-one"), &body).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get_live_status(&instance, &bren, &uuid("live-one")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        delete_live(&instance, &bren, &uuid("live-one")).await,
        StatusCode::NOT_FOUND
    );
    // The host reads the full state, and the game is still there after the refusals.
    let res = instance
        .send(get(
            &format!("/api/games/live/{}", uuid("live-one")),
            Some(&admin),
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let full: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(full["format"], "commander");
    assert_eq!(full["seats"].as_array().unwrap().len(), 2);
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn a_put_with_a_stale_base_is_refused_and_a_current_one_is_taken() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    let dev = uuid("live-base");
    let body = live_body(&dev, &seats);
    // A game from an interface that sends neither the moment nor the age is taken, and answers
    // the moment it is kept under, in its body and in the host's read.
    let res = put_live_at(&instance, &admin, &dev, "", &body).await;
    assert_eq!(res.status(), StatusCode::OK);
    let first: Value = serde_json::from_str(&text(res).await).unwrap();
    let u1 = first["updated_at"].as_i64().unwrap();
    let (_, moment) = kept_state(&instance, &admin, &dev).await;
    assert_eq!(moment, u1.to_string());
    // The same base is taken: the device's copy is the kept one.
    let mut turned: Value = serde_json::from_str(&body).unwrap();
    turned["turn"] = json!(2);
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}"),
        &turned.to_string(),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    let second: Value = serde_json::from_str(&text(res).await).unwrap();
    let u2 = second["updated_at"].as_i64().unwrap();
    assert!(u2 > u1, "the moment grows");
    // An old base with a change older than the kept one answers 409, and leaves the kept state.
    let mut stale: Value = serde_json::from_str(&body).unwrap();
    stale["turn"] = json!(3);
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}&age=3600000"),
        &stale.to_string(),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CONFLICT);
    assert!(
        text(res)
            .await
            .contains("This game went on on another device")
    );
    let (kept, _) = kept_state(&instance, &admin, &dev).await;
    assert_eq!(kept["turn"], json!(2), "the refused change is not kept");
    assert_eq!(kept_at(&instance, &dev).await, u2);
    // An old base with a newer change is taken.
    let mut newer: Value = serde_json::from_str(&body).unwrap();
    newer["turn"] = json!(4);
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}&age=0"),
        &newer.to_string(),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    // The same writer is taken with an old base: one device writes on with its own id.
    let mut written: Value = serde_json::from_str(&body).unwrap();
    written["writer"] = json!("device-a");
    written["turn"] = json!(5);
    let res = put_live_at(&instance, &admin, &dev, "", &written.to_string()).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}&age=3600000"),
        &written.to_string(),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK, "the same device writes on");
    let (kept, _) = kept_state(&instance, &admin, &dev).await;
    assert_eq!(kept["writer"], json!("device-a"));
}
#[tokio::test]
async fn the_hosts_read_writes_the_row_moment_over_the_states_own() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    let dev = uuid("live-moment");
    // A state that carries an updated_at of its own, a stale one from the device's own clock.
    let mut body: Value = serde_json::from_str(&live_body(&dev, &seats)).unwrap();
    body["updated_at"] = json!(1);
    assert_eq!(
        put_live(&instance, &admin, &dev, &body.to_string()).await,
        StatusCode::OK
    );
    // The host's read answers the row's moment in the body, written over the state's own: the
    // Android app drops answer headers, so a header would never reach it.
    let (kept, moment) = kept_state(&instance, &admin, &dev).await;
    assert_eq!(moment, kept_at(&instance, &dev).await.to_string());
    assert_ne!(
        kept["updated_at"],
        json!(1),
        "the device's own moment is written over"
    );
}
#[tokio::test]
async fn updated_at_grows_also_when_age_is_large_and_base_matches() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    let dev = uuid("live-grows");
    let body = live_body(&dev, &seats);
    let res = put_live_at(&instance, &admin, &dev, "", &body).await;
    assert_eq!(res.status(), StatusCode::OK);
    let first: Value = serde_json::from_str(&text(res).await).unwrap();
    let u1 = first["updated_at"].as_i64().unwrap();
    // The base matches, so the state is taken whatever the change's age; the moment grows by one.
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}&age=31536000000"),
        &body,
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    let second: Value = serde_json::from_str(&text(res).await).unwrap();
    let u2 = second["updated_at"].as_i64().unwrap();
    assert_eq!(u2, u1 + 1, "the moment grows also from a change long ago");
}
#[allow(clippy::too_many_lines)]
#[tokio::test]
async fn oversized_and_badly_shaped_live_states_are_refused() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // A state past 512 KiB is refused, however well it is shaped.
    let big = json!({
        "format": "commander",
        "layout": "two-facing",
        "started_at": 1_764_000_000_000i64,
        "turn": 1,
        "active": 0,
        "seats": live_pair(admin_id, bren_id),
        "padding": "x".repeat(600_000),
    });
    assert_refused(&instance, &admin, &uuid("live-big"), &big.to_string()).await;
    // A long game's state under the cap is kept: 100 KiB of padding passes.
    let kept = json!({
        "format": "commander",
        "layout": "two-facing",
        "started_at": 1_764_000_000_000i64,
        "turn": 1,
        "active": 0,
        "seats": live_pair(admin_id, bren_id),
        "padding": "x".repeat(100_000),
    });
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-long-ok"), &kept.to_string()).await,
        StatusCode::OK
    );
    // It is dropped again, so nothing above is kept.
    assert_eq!(
        delete_live(&instance, &admin, &uuid("live-long-ok")).await,
        StatusCode::NO_CONTENT
    );
    // One seat is too few and seven are too many.
    assert_refused(
        &instance,
        &admin,
        &uuid("live-few"),
        &live_body(&uuid("live-few"), &[live_user_seat(admin_id, "admin")]),
    )
    .await;
    let seven: Vec<Value> = (0..7).map(|_| live_user_seat(admin_id, "admin")).collect();
    assert_refused(
        &instance,
        &admin,
        &uuid("live-many"),
        &live_body(&uuid("live-many"), &seven),
    )
    .await;
    // A name that is empty or past 32 characters.
    let mut empty = live_user_seat(admin_id, "admin");
    empty["name"] = json!("");
    assert_refused(
        &instance,
        &admin,
        &uuid("live-empty"),
        &live_body(
            &uuid("live-empty"),
            &[empty, live_user_seat(bren_id, "Bren")],
        ),
    )
    .await;
    let mut long = live_user_seat(admin_id, "admin");
    long["name"] = json!("x".repeat(33));
    assert_refused(
        &instance,
        &admin,
        &uuid("live-long"),
        &live_body(&uuid("live-long"), &[long, live_user_seat(bren_id, "Bren")]),
    )
    .await;
    // A writer id past 64 characters is not a game the server can read.
    let mut long_writer: Value = serde_json::from_str(&live_body(
        &uuid("live-writer"),
        &live_pair(admin_id, bren_id),
    ))
    .unwrap();
    long_writer["writer"] = json!("x".repeat(65));
    assert_refused(
        &instance,
        &admin,
        &uuid("live-writer"),
        &long_writer.to_string(),
    )
    .await;
    // A seated user that no longer exists: the game is kept, its seat sitting on as a guest by
    // its name rather than the save refused.
    let ghost = live_body(
        &uuid("live-ghost"),
        &[
            live_user_seat(99_999, "Ghost"),
            live_user_seat(bren_id, "Bren"),
        ],
    );
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-ghost"), &ghost).await,
        StatusCode::OK
    );
    // Not a game at all.
    assert_refused(&instance, &admin, &uuid("live-junk"), "not a game").await;
    // An unknown format and an unknown layout.
    let bad_format = json!({
        "format": "legacy",
        "layout": "two-facing",
        "started_at": 1_764_000_000_000i64,
        "turn": 1,
        "active": 0,
        "seats": live_pair(admin_id, bren_id),
    });
    assert_refused(
        &instance,
        &admin,
        &uuid("live-format"),
        &bad_format.to_string(),
    )
    .await;
    let bad_layout = json!({
        "format": "commander",
        "layout": "nine-sides",
        "started_at": 1_764_000_000_000i64,
        "turn": 1,
        "active": 0,
        "seats": live_pair(admin_id, bren_id),
    });
    assert_refused(
        &instance,
        &admin,
        &uuid("live-layout"),
        &bad_layout.to_string(),
    )
    .await;
    // Only the kept ghost game above.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Vec<Value> = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["device_id"], json!(uuid("live-ghost")));
}
#[tokio::test]
async fn saving_a_finished_game_removes_its_live_game() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let live = live_body(&uuid("live-two"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-two"), &live).await,
        StatusCode::OK
    );
    // The finished game is saved under the same device id, in the same step that drops the live one.
    let finished = game_body(
        &uuid("live-two"),
        Some(0),
        &[
            seat(Some(admin_id), false, "admin"),
            seat(Some(bren_id), false, "Bren"),
        ],
    );
    assert_eq!(
        post_game(&instance, &admin, &finished).await,
        StatusCode::OK
    );
    assert_eq!(
        get_live_status(&instance, &admin, &uuid("live-two")).await,
        StatusCode::NOT_FOUND
    );
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // The finished game is kept.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn deleting_a_user_removes_the_live_games_they_host() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // Bren hosts a live game with the admin seated.
    let live = live_body(
        &uuid("live-three"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(admin_id, "admin"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-three"), &live).await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    // The admin deletes Bren; the game he hosts goes with him, and so does the admin's seat in it.
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/users/{bren_id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        get_live_status(&instance, &admin, &uuid("live-three")).await,
        StatusCode::NOT_FOUND
    );
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn a_live_game_keeps_saving_after_one_of_its_players_is_deleted() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "gus", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let gus_id = user_id(&instance, "gus").await;
    // The admin hosts a live game with Gus seated; Gus is deleted while it runs.
    let body = live_body(
        &uuid("live-gone"),
        &[
            live_user_seat(admin_id, "admin"),
            live_user_seat(gus_id, "Gus"),
        ],
    );
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-gone"), &body).await,
        StatusCode::OK
    );
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/users/{gus_id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    // The device sends the game on, Gus's seat and all: it is kept, the seat sitting on as a
    // guest by his name rather than the whole save refused.
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-gone"), &body).await,
        StatusCode::OK
    );
    let stored: String = sqlx::query_scalar("SELECT state FROM live_games WHERE device_id = ?")
        .bind(uuid("live-gone"))
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let stored: Value = serde_json::from_str(&stored).unwrap();
    let seats = stored["seats"].as_array().unwrap();
    assert_eq!(seats.len(), 2);
    assert_eq!(seats[0]["who"]["id"], json!(admin_id));
    assert_eq!(
        seats[1]["who"],
        json!({ "kind": "guest" }),
        "the deleted user is still named"
    );
    assert_eq!(seats[1]["name"], json!("Gus"), "the seat keeps its name");
    // The game still lists, with both seats as before, the guest's among them.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["seats"].as_array().unwrap().len(), 2);
}
#[tokio::test]
async fn a_live_game_with_no_change_for_a_day_is_stalled() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-stalled"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-stalled"), &body).await,
        StatusCode::OK
    );
    // A change older than a day makes the game stalled.
    sqlx::query("UPDATE live_games SET updated_at = updated_at - 90_000_000")
        .execute(&instance.state.db)
        .await
        .unwrap();
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list[0]["stalled"], true);
}
#[tokio::test]
async fn a_stalled_game_is_answered_only_to_its_host_its_seats_and_an_admin() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let coral = instance.member(&admin, "coral", &common::password()).await;
    let bren_id = user_id(&instance, "bren").await;
    let gus_id = user_id(&instance, "gus").await;
    // Bren hosts; gus sits; the admin and coral neither host nor sit.
    let body = live_body(
        &uuid("live-stalled"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(gus_id, "Gus"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-stalled"), &body).await,
        StatusCode::OK
    );
    // A change older than a day makes the game stalled.
    sqlx::query("UPDATE live_games SET updated_at = updated_at - 90_000_000")
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The host sees it, stalled.
    let res = instance.send(get("/api/games/live", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["stalled"], true);
    assert_eq!(games[0]["is_host"], true);
    // A seated user sees it too.
    let res = instance.send(get("/api/games/live", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["seated"], true);
    // An admin sees it, though it neither hosts nor sits in.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!(games[0]["is_host"], false);
    assert_eq!(games[0]["seated"], false);
    assert_eq!(games[0]["can_close"], true);
    // Coral, who neither hosts, sits nor administers, is told of no games at all.
    let res = instance.send(get("/api/games/live", Some(&coral))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn watching_a_live_game_answers_its_state_to_any_signed_in_user() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let gus_password = common::password();
    instance.member(&admin, "gus", &gus_password).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-watch"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-watch"), &body).await,
        StatusCode::OK
    );
    // A change carrying a history of its own: watching leaves the history out, an empty list in
    // its place, and the host's own read keeps it.
    let mut with_history: Value = serde_json::from_str(&body).unwrap();
    with_history["history"] = json!([{ "turn": 1, "note": "a move" }]);
    assert_eq!(
        put_live(
            &instance,
            &admin,
            &uuid("live-watch"),
            &with_history.to_string()
        )
        .await,
        StatusCode::OK
    );
    // A user who does not sit is answered the stored state, the same JSON the host is, less the
    // history.
    let gus = instance.sign_in_as("gus", &gus_password).await;
    assert_eq!(
        watch_status(&instance, Some(&gus), &uuid("live-watch")).await,
        StatusCode::OK
    );
    let res = instance
        .send(get(
            &format!("/api/games/live/{}/watch", uuid("live-watch")),
            Some(&gus),
        ))
        .await;
    let watched: Value = serde_json::from_str(&text(res).await).unwrap();
    let res = instance
        .send(get(
            &format!("/api/games/live/{}", uuid("live-watch")),
            Some(&admin),
        ))
        .await;
    let full: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(watched["history"], json!([]));
    assert_eq!(full["history"], json!([{ "turn": 1, "note": "a move" }]));
    let mut watched = watched;
    watched["history"] = full["history"].clone();
    assert_eq!(watched, full);
    assert_eq!(watched["id"], json!(uuid("live-watch")));
    // Signed out, the watch answers 401.
    assert_eq!(
        watch_status(&instance, None, &uuid("live-watch")).await,
        StatusCode::UNAUTHORIZED
    );
    // An id that is no game answers 404.
    assert_eq!(
        watch_status(&instance, Some(&gus), "no-such-game").await,
        StatusCode::NOT_FOUND
    );
    // The game discarded, the watch answers 404 to everyone.
    assert_eq!(
        delete_live(&instance, &admin, &uuid("live-watch")).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        watch_status(&instance, Some(&gus), &uuid("live-watch")).await,
        StatusCode::NOT_FOUND
    );
}
#[tokio::test]
async fn a_live_state_that_is_not_an_object_is_refused() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // serde reads a struct from a JSON array of its fields in order, so a state sent as one would
    // be read and then panic the writes by index; it is refused here, with the text of an
    // unreadable game, and nothing is kept under the id.
    let as_array = json!([
        "commander",
        "two-facing",
        1_764_000_000_000i64,
        1,
        0,
        null,
        live_pair(admin_id, bren_id),
    ]);
    let device = uuid("live-array");
    let res = instance
        .send(with_cookie(
            write(
                Method::PUT,
                &format!("/api/games/live/{device}"),
                &as_array.to_string(),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let body: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        body["error"],
        json!("That is not a game the server can read")
    );
    assert_eq!(
        get_live_status(&instance, &admin, &device).await,
        StatusCode::NOT_FOUND
    );
}
#[tokio::test]
async fn watching_a_stalled_game_is_hidden_from_an_outsider() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let coral = instance.member(&admin, "coral", &common::password()).await;
    let bren_id = user_id(&instance, "bren").await;
    let gus_id = user_id(&instance, "gus").await;
    // Bren hosts; gus sits; coral neither hosts nor sits.
    let body = live_body(
        &uuid("live-stalled-watch"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(gus_id, "Gus"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-stalled-watch"), &body).await,
        StatusCode::OK
    );
    // A change older than a day makes the game stalled.
    sqlx::query("UPDATE live_games SET updated_at = updated_at - 90_000_000")
        .execute(&instance.state.db)
        .await
        .unwrap();
    // The host, the seated user and an admin are answered the state.
    assert_eq!(
        watch_status(&instance, Some(&bren), &uuid("live-stalled-watch")).await,
        StatusCode::OK
    );
    assert_eq!(
        watch_status(&instance, Some(&gus), &uuid("live-stalled-watch")).await,
        StatusCode::OK
    );
    assert_eq!(
        watch_status(&instance, Some(&admin), &uuid("live-stalled-watch")).await,
        StatusCode::OK
    );
    // Coral, who neither hosts, sits nor administers, is told the game does not exist.
    assert_eq!(
        watch_status(&instance, Some(&coral), &uuid("live-stalled-watch")).await,
        StatusCode::NOT_FOUND
    );
}
#[tokio::test]
async fn thirty_live_games_are_all_listed_with_their_records() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // One saved game admin won, and bren accepted his seat: the records the live seats carry.
    let saved = game_body(
        &uuid("saved-many"),
        Some(0),
        &[
            seat(Some(admin_id), false, "admin"),
            seat(Some(bren_id), false, "Bren"),
        ],
    );
    assert_eq!(post_game(&instance, &admin, &saved).await, StatusCode::OK);
    assert_eq!(
        answer_games(
            &instance,
            &bren,
            &[game_id(&instance, &uuid("saved-many")).await],
            true
        )
        .await,
        StatusCode::NO_CONTENT
    );
    let gus = instance.member(&admin, "gus", &common::password()).await;
    // Thirty live games, ten a host, each with the two users as its seats.
    for i in 0..30 {
        let device = uuid(&format!("live-many-{i}"));
        let body = live_body(
            &device,
            &[
                live_user_seat(admin_id, "admin"),
                live_user_seat(bren_id, "Bren"),
            ],
        );
        assert_eq!(
            put_live(&instance, [&admin, &bren, &gus][i / 10], &device, &body).await,
            StatusCode::OK
        );
    }
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let games = list.as_array().unwrap();
    assert_eq!(games.len(), 30);
    // Every game carries the seated users' records, read for the whole list in one query.
    for game in games {
        let seats = game["seats"].as_array().unwrap();
        assert_eq!(seats.len(), 2);
        assert_eq!(seats[0]["games"], json!(1));
        assert_eq!(seats[0]["wins"], json!(1));
        assert_eq!(seats[1]["games"], json!(1));
        assert_eq!(seats[1]["wins"], json!(0));
    }
}

#[tokio::test]
async fn a_finished_game_with_an_unclaimed_seat_saves_and_lists() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let admin_id = user_id(&instance, "admin").await;
    // The second seat is unclaimed: no user and no guest, named by its seat number.
    let body = game_at(
        "unclaimed-one",
        Some(0),
        OCT_31 - 3_600,
        OCT_31,
        4,
        None,
        &[
            seat(Some(admin_id), false, "admin"),
            seat(None, false, "Player 2"),
        ],
    );
    assert_eq!(post_game(&instance, &admin, &body).await, StatusCode::OK);
    let res = instance.send(get("/api/games", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let games: Value = serde_json::from_str(&text(res).await).unwrap();
    let seats = games[0]["seats"].as_array().unwrap();
    assert_eq!(seats.len(), 2);
    assert_eq!(seats[1]["user"], Value::Null);
    assert_eq!(seats[1]["name"], "Player 2");
    // The seat is kept as unclaimed, which is the only thing the statistics leave out.
    let unclaimed: i64 = sqlx::query_scalar("SELECT unclaimed FROM game_seats WHERE seat = 1")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(unclaimed, 1);
    // The statistics count the host's game, and leave the unclaimed seat out of the opponents.
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let answer: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(answer["games"], json!(1));
    assert_eq!(answer["opponents"], json!([]));
}
#[tokio::test]
async fn a_guest_counts_by_name() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let admin_id = user_id(&instance, "admin").await;
    // The admin wins against Bren; a guest with no account, kept by his name.
    assert_eq!(
        post_game(
            &instance,
            &admin,
            &game_body(
                &uuid("gone-guest"),
                Some(0),
                &[
                    seat(Some(admin_id), false, "admin"),
                    seat(None, true, "Bren")
                ]
            ),
        )
        .await,
        StatusCode::OK
    );
    let res = instance.send(get("/api/games/stats", Some(&admin))).await;
    let stats: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        stats["opponents"],
        json!([{ "name": "Bren", "games": 1, "my_wins": 1, "their_wins": 0, "art": null }])
    );
}

#[tokio::test]
async fn a_live_state_with_an_unclaimed_seat_is_accepted() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let admin_id = user_id(&instance, "admin").await;
    let seats = vec![
        live_user_seat(admin_id, "admin"),
        live_seat(&Value::Null, "Player 2"),
    ];
    let body = live_body(&uuid("live-unclaimed"), &seats);
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-unclaimed"), &body).await,
        StatusCode::OK
    );
    // The summary lists the unclaimed seat as it is, and the host can read the state back.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list[0]["seats"][1]["name"], "Player 2");
    assert_eq!(
        get_live_status(&instance, &admin, &uuid("live-unclaimed")).await,
        StatusCode::OK
    );
}
#[tokio::test]
async fn list_live_for_an_admin_lists_another_users_game() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // Bren hosts a game the admin does not sit in.
    let body = live_body(
        &uuid("live-admin"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(admin_id, "admin"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-admin"), &body).await,
        StatusCode::OK
    );
    // The admin is answered every live game on the instance, with can_close and not as host.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["device_id"], uuid("live-admin"));
    assert_eq!(list[0]["is_host"], false);
    assert_eq!(list[0]["can_close"], true);
    // The admin sits a seat of it, so it counts as seated for them too.
    assert_eq!(list[0]["seated"], true);
    // A user who neither hosts nor sits sees the game too, as every signed-in user does.
    let gus_password = common::password();
    instance.member(&admin, "gus", &gus_password).await;
    let gus = instance.sign_in_as("gus", &gus_password).await;
    let res = instance.send(get("/api/games/live", Some(&gus))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["is_host"], false);
    assert_eq!(list[0]["seated"], false);
    assert_eq!(list[0]["can_close"], false);
}
#[tokio::test]
async fn an_admin_discards_another_users_live_game_and_it_stays_closed() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-discard"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-discard"), &body).await,
        StatusCode::OK
    );
    // The admin discards the game Bren hosts; it is gone for everyone.
    assert_eq!(
        delete_live(&instance, &admin, &uuid("live-discard")).await,
        StatusCode::NO_CONTENT
    );
    let res = instance.send(get("/api/games/live", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // A device still showing it cannot put it back: the put answers 410 Gone.
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-discard"), &body).await,
        StatusCode::GONE
    );
}
#[tokio::test]
async fn a_discarded_game_sent_as_finished_is_gone_and_a_saved_one_is_answered() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    // A game discarded while it runs: its device id is recorded closed.
    let discarded = uuid("live-discarded-result");
    let res = put_live_at(
        &instance,
        &admin,
        &discarded,
        "",
        &live_body(&discarded, &seats),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        delete_live(&instance, &admin, &discarded).await,
        StatusCode::NO_CONTENT
    );
    // Sent as finished under that id, it is Gone and saves nothing: it was discarded.
    let result = game_body(
        &discarded,
        Some(0),
        &[seat(None, true, "Ana"), seat(None, true, "Bo")],
    );
    assert_eq!(
        post_game(&instance, &admin, &result).await,
        StatusCode::GONE
    );
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        list.as_array().unwrap().len(),
        0,
        "a discarded game was saved"
    );
    // A saved game sent again is still answered, the retry after a lost answer.
    let saved = uuid("live-saved-again");
    let result = game_body(
        &saved,
        Some(0),
        &[seat(None, true, "Ana"), seat(None, true, "Bo")],
    );
    assert_eq!(post_game(&instance, &admin, &result).await, StatusCode::OK);
    assert_eq!(post_game(&instance, &admin, &result).await, StatusCode::OK);
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn a_seated_user_who_is_not_host_cannot_end_the_game() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-not-host"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-not-host"), &body).await,
        StatusCode::OK
    );
    // Bren sits but does not host and is no admin: the end is answered as if the game were not his.
    assert_eq!(
        end_live(&instance, &bren, &uuid("live-not-host"), Some(0))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // The game is still going on for its host.
    let res = instance.send(get("/api/games/live", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn ending_a_live_game_saves_it_under_its_host_with_the_winner() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // Bren hosts; the admin ends the game and picks seat 1, Bren's.
    let body = live_body(
        &uuid("live-end"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(admin_id, "admin"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-end"), &body).await,
        StatusCode::OK
    );
    let res = end_live(&instance, &admin, &uuid("live-end"), Some(1)).await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(saved["winner"], json!(1));
    assert_eq!(saved["turns"], json!(1));
    // The started moment is the live game's, in the seconds the server keeps.
    assert_eq!(saved["started_at"], json!(1_764_000_000));
    // The game is kept under the live game's host, not under the admin who ended it.
    let host: Option<i64> = sqlx::query_scalar("SELECT host FROM games WHERE device_id = ?")
        .bind(uuid("live-end"))
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(host, Some(bren_id));
    // It shows in the host's history, and the live game is gone and closed.
    let res = instance.send(get("/api/games", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["device_id"], uuid("live-end"));
    assert_eq!(
        get_live_status(&instance, &bren, &uuid("live-end")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-end"), &body).await,
        StatusCode::GONE
    );
}
#[tokio::test]
async fn an_admin_ending_a_live_game_leaves_its_host_accepted_and_the_admin_waiting() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    // Bren hosts a live game with the admin seated; the admin ends it.
    let body = live_body(
        &uuid("live-end-seat"),
        &[
            live_user_seat(bren_id, "Bren"),
            live_user_seat(admin_id, "admin"),
        ],
    );
    assert_eq!(
        put_live(&instance, &bren, &uuid("live-end-seat"), &body).await,
        StatusCode::OK
    );
    assert_eq!(
        end_live(&instance, &admin, &uuid("live-end-seat"), Some(0))
            .await
            .status(),
        StatusCode::OK
    );
    // The host's seat is accepted at once; the admin's seat waits for the admin, whoever ends.
    assert_eq!(
        seat_answer(&instance, &uuid("live-end-seat"), bren_id).await,
        "accepted"
    );
    assert_eq!(
        seat_answer(&instance, &uuid("live-end-seat"), admin_id).await,
        "waiting"
    );
    // Bren has the game in his history and waits on nothing.
    let res = instance.send(get("/api/games", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let res = instance.send(get("/api/games/waiting", Some(&bren))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // The admin waits on it, with the host's name, and has no history of it.
    let res = instance.send(get("/api/games/waiting", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    let waiting = list.as_array().unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0]["device_id"], uuid("live-end-seat"));
    assert_eq!(waiting[0]["host"], "bren");
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn ending_a_live_game_can_be_a_draw() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let body = live_body(&uuid("live-draw"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-draw"), &body).await,
        StatusCode::OK
    );
    let res = end_live(&instance, &admin, &uuid("live-draw"), None).await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert!(saved["winner"].is_null());
    // The game is kept as a draw, and the live game is closed.
    let res = instance.send(get("/api/games", Some(&admin))).await;
    let list: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(list[0]["winner"].is_null());
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-draw"), &body).await,
        StatusCode::GONE
    );
}
#[tokio::test]
async fn a_game_ended_from_the_server_ends_at_its_last_change() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    let dev = uuid("live-end-moment");
    let body = live_body(&dev, &seats);
    let res = put_live_at(&instance, &admin, &dev, "", &body).await;
    assert_eq!(res.status(), StatusCode::OK);
    let first: Value = serde_json::from_str(&text(res).await).unwrap();
    let u1 = first["updated_at"].as_i64().unwrap();
    // A change older than now is the last change at the table.
    let res = put_live_at(
        &instance,
        &admin,
        &dev,
        &format!("?base={u1}&age=3600000"),
        &body,
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    let second: Value = serde_json::from_str(&text(res).await).unwrap();
    let u2 = second["updated_at"].as_i64().unwrap();
    let res = end_live(&instance, &admin, &dev, Some(0)).await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        saved["ended_at"],
        json!(u2 / 1000),
        "the end is the last change at the table"
    );
    // A start after the last change still ends at the start, never before it.
    let later = uuid("live-end-later");
    let mut started_later: Value = serde_json::from_str(&live_body(&later, &seats)).unwrap();
    started_later["started_at"] = json!(4_000_000_000_000i64);
    let res = put_live_at(&instance, &admin, &later, "", &started_later.to_string()).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = end_live(&instance, &admin, &later, None).await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(saved["started_at"], json!(4_000_000_000i64));
    assert_eq!(saved["ended_at"], json!(4_000_000_000i64));
}
#[tokio::test]
async fn ending_a_live_game_keeps_everything_about_its_seats() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let deck = instance.new_deck(&admin, "Storm", None).await;
    let admin_id = user_id(&instance, "admin").await;
    let dev = uuid("live-end-seats");
    // A user with a deck and commanders, a guest with counters, and an empty seat; the game
    // started from another seat than the one whose turn it is.
    let seats = vec![
        json!({
            "who": { "kind": "user", "id": admin_id },
            "name": "admin",
            "colour": "slate",
            "art": null,
            "deck": { "id": deck, "name": "Storm" },
            "commanders": ["Slimefoot", "Gisha"],
            "life": 20,
            "poison": 1,
            "out": false,
            "out_by": null,
            "counters": [{ "kind": "poison", "name": "", "value": 1 }],
            "time_ms": 60_000,
        }),
        json!({
            "who": { "kind": "guest" },
            "name": "Gene",
            "colour": "slate",
            "art": null,
            "deck": null,
            "commanders": [],
            "life": 40,
            "poison": 0,
            "out": true,
            "out_by": "life",
            "counters": [{ "kind": "tax", "name": "", "value": 2 }],
            "time_ms": 0,
        }),
        json!({
            "who": null,
            "name": "Player 3",
            "colour": "slate",
            "art": null,
            "deck": null,
            "commanders": [],
            "life": 40,
            "poison": 0,
            "out": false,
            "out_by": null,
            "counters": [],
            "time_ms": 0,
        }),
    ];
    let mut body: Value = serde_json::from_str(&live_body(&dev, &seats)).unwrap();
    body["first"] = json!(2);
    body["active"] = json!(0);
    let res = put_live_at(&instance, &admin, &dev, "", &body.to_string()).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = end_live(&instance, &admin, &dev, Some(1)).await;
    assert_eq!(res.status(), StatusCode::OK);
    let saved: Value = serde_json::from_str(&text(res).await).unwrap();
    let kept = saved["seats"].as_array().unwrap();
    assert_eq!(kept.len(), 3);
    // The user's seat keeps its user, deck, commanders, counters and time.
    assert_eq!(kept[0]["user"], json!(admin_id));
    assert_eq!(kept[0]["deck"], json!(deck));
    assert_eq!(kept[0]["deck_name"], json!("Storm"));
    assert_eq!(kept[0]["commanders"], json!(["Slimefoot", "Gisha"]));
    assert_eq!(kept[0]["life"], json!(20));
    assert_eq!(kept[0]["poison"], json!(1));
    assert_eq!(
        kept[0]["counters"],
        json!([{ "kind": "poison", "name": "", "value": 1 }])
    );
    assert_eq!(kept[0]["time_ms"], json!(60_000));
    // The guest's seat keeps its name, its way out and its counters, and names no user.
    assert!(kept[1]["user"].is_null());
    assert_eq!(kept[1]["name"], json!("Gene"));
    assert_eq!(kept[1]["out"], json!(true));
    assert_eq!(kept[1]["out_by"], json!("life"));
    assert_eq!(
        kept[1]["counters"],
        json!([{ "kind": "tax", "name": "", "value": 2 }])
    );
    // The empty seat stays empty.
    assert!(kept[2]["user"].is_null());
    assert_eq!(kept[2]["name"], json!("Player 3"));
    // Unclaimed: the empty seat only; the user and the guest are not unclaimed. And the start
    // seat is kept, different from the active one.
    let game = game_id(&instance, &dev).await;
    let first_seat: Option<i64> = sqlx::query_scalar("SELECT first_seat FROM games WHERE id = ?")
        .bind(game)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(first_seat, Some(2), "the start seat is kept");
    for (seat_no, unclaimed) in [(0, 0), (1, 0), (2, 1)] {
        let kept: i64 =
            sqlx::query_scalar("SELECT unclaimed FROM game_seats WHERE game = ? AND seat = ?")
                .bind(game)
                .bind(seat_no)
                .fetch_one(&instance.state.db)
                .await
                .unwrap();
        assert_eq!(kept, unclaimed, "seat {seat_no}");
    }
}

#[tokio::test]
async fn a_seated_user_cannot_end_a_live_game_by_saving_a_result_for_it() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let admin_id = user_id(&instance, "admin").await;
    let bren_id = user_id(&instance, "bren").await;
    let live = live_body(&uuid("live-forged"), &live_pair(admin_id, bren_id));
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-forged"), &live).await,
        StatusCode::OK
    );
    let result = game_body(
        &uuid("live-forged"),
        Some(1),
        &[
            seat(Some(admin_id), false, "admin"),
            seat(Some(bren_id), false, "Bren"),
        ],
    );
    assert_eq!(
        post_game(&instance, &bren, &result).await,
        StatusCode::NOT_FOUND
    );
    // The game goes on for its host, who can still save its real result, once.
    assert_eq!(
        put_live(&instance, &admin, &uuid("live-forged"), &live).await,
        StatusCode::OK
    );
    assert_eq!(post_game(&instance, &admin, &result).await, StatusCode::OK);
    assert_eq!(post_game(&instance, &admin, &result).await, StatusCode::OK);
    // Nor is a saved game answered to another who sends its id.
    assert_eq!(
        post_game(&instance, &bren, &result).await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_user_with_fifty_live_games_cannot_start_another() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let bren = instance.member(&admin, "bren", &common::password()).await;
    let seats = live_pair(
        user_id(&instance, "admin").await,
        user_id(&instance, "bren").await,
    );
    let id = |n: usize| uuid(&format!("fifty-{n}"));
    // Eleven games, as many as a device may have started offline: all are kept.
    for n in 0..11 {
        assert_eq!(
            put_live(&instance, &admin, &id(n), &live_body(&id(n), &seats)).await,
            StatusCode::OK
        );
    }
    // Up to fifty.
    for n in 11..50 {
        assert_eq!(
            put_live(&instance, &admin, &id(n), &live_body(&id(n), &seats)).await,
            StatusCode::OK
        );
    }
    // The fifty-first is refused.
    let res = instance
        .send(with_cookie(
            write(
                Method::PUT,
                &format!("/api/games/live/{}", id(50)),
                &live_body(&id(50), &seats),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(
        text(res)
            .await
            .contains("You have 50 games in progress. End or discard one to start another.")
    );
    // The fifty go on, and someone who only sits in them starts their own.
    assert_eq!(
        put_live(&instance, &admin, &id(0), &live_body(&id(0), &seats)).await,
        StatusCode::OK
    );
    assert_eq!(
        put_live(&instance, &bren, &id(51), &live_body(&id(51), &seats)).await,
        StatusCode::OK
    );
    // The refused game was played on its device: its result is still saved, and frees no place.
    let finished = game_body(
        &id(50),
        Some(0),
        &[seat(None, true, "Ana"), seat(None, true, "Bo")],
    );
    assert_eq!(
        post_game(&instance, &admin, &finished).await,
        StatusCode::OK
    );
    assert_eq!(
        put_live(&instance, &admin, &id(52), &live_body(&id(52), &seats)).await,
        StatusCode::BAD_REQUEST
    );
    // Discarding one makes room for one.
    assert_eq!(
        delete_live(&instance, &admin, &id(3)).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        put_live(&instance, &admin, &id(52), &live_body(&id(52), &seats)).await,
        StatusCode::OK
    );
    // An id no device makes is refused, live or finished.
    assert_eq!(
        put_live(&instance, &bren, "game-1", &live_body("game-1", &seats)).await,
        StatusCode::BAD_REQUEST
    );
    let odd = game_body(
        "game-1",
        None,
        &[seat(None, true, "Ana"), seat(None, true, "Bo")],
    );
    assert_eq!(
        post_game(&instance, &admin, &odd).await,
        StatusCode::BAD_REQUEST
    );
}
#[tokio::test]
async fn me_answers_the_signed_in_users_id() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // Signed in, the id is the user's number, where the name is.
    let res = instance.send(get("/api/auth/me", Some(&admin))).await;
    let me: Value = serde_json::from_str(&text(res).await).unwrap();
    let id = user_id(&instance, "admin").await;
    assert_eq!(me["id"], json!(id));
    assert_eq!(me["username"], json!("admin"));
    // Signed out, both are nothing.
    let res = instance.send(get("/api/auth/me", None)).await;
    let me: Value = serde_json::from_str(&text(res).await).unwrap();
    assert!(me["id"].is_null());
    assert!(me["username"].is_null());
}
