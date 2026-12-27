//! The spoilers panel's server side: the list keeps Scryfall's order and each card's first
//! sighting, the seen moment belongs to each account alone, and a search that finds nothing is an
//! empty list. No test reaches Scryfall: the search answer stands in the outside cache under the
//! key the handler asks with, as a fresh answer of its own would.
mod common;
use std::net::SocketAddr;

use aethertap::identity::CSRF_HEADER;
use aethertap::time::now;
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
    /// Puts a second user in with the same password, and answers a session cookie for them. The
    /// seen moment belongs to its account alone, so a test signs a second one in to keep it apart.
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
    /// Stands a fresh spoiler-search answer in the cache, under the key the search asks with.
    async fn seed_search(&self, answer: Value) {
        sqlx::query(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, ?, 1, ?)",
        )
        .bind(cache_key(search_url().as_str()))
        .bind(answer.to_string())
        .bind(now() + 3600)
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// One look at the spoilers, answered with their JSON.
    async fn spoilers(&self, cookie: &str) -> Value {
        let res = self
            .send(with_cookie(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/spoilers")
                    .body(Body::empty())
                    .unwrap(),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str(&text(res).await).unwrap()
    }
}

/// The address the spoilers search asks Scryfall at, built as the handler builds it.
fn search_url() -> reqwest::Url {
    reqwest::Url::parse_with_params(
        "https://api.scryfall.com/cards/search",
        &[
            ("q", "date>today not:reprint"),
            ("unique", "cards"),
            ("order", "spoiled"),
            ("dir", "desc"),
            ("page", "1"),
        ],
    )
    .unwrap()
}

/// The cache key a GET stands under, as the outside cache keeps it: the method, a space, the URL.
fn cache_key(url: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"GET ");
    h.update(url);
    hex::encode(h.finalize())
}

/// One spoiled card as Scryfall answers it, with just what the list reads of it.
fn spoiled(id: &str, name: &str) -> Value {
    json!({
        "id": id,
        "name": name,
        "layout": "normal",
        "type_line": "Card",
        "image_uris": { "png": format!("https://cards.scryfall.io/{id}.png") }
    })
}

/// A search answer holding these cards, in this order.
fn answer(cards: &[Value]) -> Value {
    json!({ "object": "list", "total_cards": cards.len(), "has_more": false, "data": cards })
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
async fn the_list_keeps_scryfall_order_and_a_first_seen_stays() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance
        .seed_search(answer(&[
            spoiled("c", "Card Three"),
            spoiled("a", "Card One"),
            spoiled("b", "Card Two"),
        ]))
        .await;
    let before = now();
    let first = instance.spoilers(&cookie).await;
    let after = now();
    let cards = first["cards"].as_array().unwrap();
    // Scryfall's order stands: newest spoiled first, as it answered them.
    let ids: Vec<&str> = cards
        .iter()
        .map(|c| c["card"]["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c", "a", "b"]);
    // Each carries the moment it was seen: now, in the seconds the other tables keep.
    let seen: Vec<&str> = cards
        .iter()
        .map(|c| c["first_seen"].as_str().unwrap())
        .collect();
    for s in &seen {
        let at: i64 = s.parse().unwrap();
        assert!((before..=after).contains(&at), "{s} is not this moment");
    }
    // A second fetch keeps every first sighting: the search answered the same cards again.
    let again = instance.spoilers(&cookie).await;
    assert_eq!(again["cards"], first["cards"]);
    // The table holds each card once, with its one moment.
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT card_id, first_seen FROM spoilers ORDER BY card_id")
            .fetch_all(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            ("a".to_owned(), seen[1].to_owned()),
            ("b".to_owned(), seen[2].to_owned()),
            ("c".to_owned(), seen[0].to_owned()),
        ]
    );
}

#[tokio::test]
async fn a_card_seen_before_keeps_its_one_moment_where_the_others_get_now() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // Card b was seen on an earlier search; a and c are new to this one.
    sqlx::query("INSERT INTO spoilers (card_id, first_seen) VALUES ('b', '1000000')")
        .execute(&instance.state.db)
        .await
        .unwrap();
    instance
        .seed_search(answer(&[
            spoiled("c", "Card Three"),
            spoiled("a", "Card One"),
            spoiled("b", "Card Two"),
        ]))
        .await;
    let before = now();
    let first = instance.spoilers(&cookie).await;
    let after = now();
    let cards = first["cards"].as_array().unwrap();
    // Scryfall's order stands.
    let ids: Vec<&str> = cards
        .iter()
        .map(|c| c["card"]["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c", "a", "b"]);
    // The known card keeps its older first sighting, untouched; the new ones carry this moment.
    assert_eq!(cards[2]["first_seen"], json!("1000000"));
    for c in [&cards[0], &cards[1]] {
        let at: i64 = c["first_seen"].as_str().unwrap().parse().unwrap();
        assert!(
            (before..=after).contains(&at),
            "{} is not this moment",
            c["first_seen"]
        );
    }
    // A second fetch keeps every first sighting, the older one among them.
    let again = instance.spoilers(&cookie).await;
    assert_eq!(again["cards"], first["cards"]);
}

#[tokio::test]
async fn a_card_the_search_lists_twice_is_listed_twice() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // unique=cards keeps this from Scryfall in practice, but a repeated card must simply be
    // listed again, with the one first sighting, rather than refused.
    instance
        .seed_search(answer(&[
            spoiled("a", "Card One"),
            spoiled("b", "Card Two"),
            spoiled("a", "Card One"),
        ]))
        .await;
    let first = instance.spoilers(&cookie).await;
    let cards = first["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 3);
    let ids: Vec<&str> = cards
        .iter()
        .map(|c| c["card"]["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["a", "b", "a"]);
    assert_eq!(cards[0]["first_seen"], cards[2]["first_seen"]);
    // The table still holds each card once.
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spoilers WHERE card_id = 'a'")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(rows, 1);
}

#[tokio::test]
async fn the_seen_moment_is_null_until_set_and_belongs_to_each_account() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    instance
        .seed_search(answer(&[spoiled("a", "Card One")]))
        .await;
    // Before the first look: none yet, so the panel marks every spoiler New.
    assert!(instance.spoilers(&admin).await["seen_at"].is_null());
    // Marking seen answers no content and sets the moment.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/spoilers/seen", "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let seen_at = instance.spoilers(&admin).await["seen_at"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(seen_at, "");
    // Another account has not looked: its own none stands, whatever the first did.
    let second = instance.sign_in_second().await;
    assert!(instance.spoilers(&second).await["seen_at"].is_null());
}

#[tokio::test]
async fn a_search_that_finds_nothing_lists_no_cards() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // Scryfall answers a search that finds nothing with a 404 and an error body, which the handler
    // takes for no spoilers rather than an error. No test can send that 404 itself: this is the
    // nothing-found answer's shape standing in the cache, with no cards under it.
    instance
        .seed_search(json!({
            "object": "error",
            "code": "not_found",
            "details": "No cards were found matching your parameters"
        }))
        .await;
    let answer = instance.spoilers(&cookie).await;
    assert_eq!(answer["cards"], json!([]));
    assert!(answer["seen_at"].is_null());
}

#[tokio::test]
async fn the_list_holds_at_most_sixty_cards() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    let many: Vec<Value> = (0..65)
        .map(|i| spoiled(&format!("card-{i}"), &format!("Card {i}")))
        .collect();
    instance.seed_search(answer(&many)).await;
    let cards = instance.spoilers(&cookie).await["cards"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(cards.len(), 60);
    // The order stands to the cut: the newest sixty, as Scryfall answered them.
    assert_eq!(cards[0]["card"]["id"], json!("card-0"));
    assert_eq!(cards[59]["card"]["id"], json!("card-59"));
    // Every card the search answered is recorded, cut or not, so its first sighting stands.
    let kept: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spoilers")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(kept, 65);
}
