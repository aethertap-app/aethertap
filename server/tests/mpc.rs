//! The first-available ask and the MPC addresses, against the real router. The asks stand on
//! pictures kept at their cache files, so none goes to Google.

mod common;

use std::net::SocketAddr;

use aethertap::identity::CSRF_HEADER;
use aethertap::{AppState, http, images};
use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use argon2::password_hash::phc::PasswordHash;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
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
            .bind(0_i64)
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

    /// Signs in the admin and returns the session cookie.
    async fn sign_in(&self) -> String {
        let res = self
            .send(write(
                Method::POST,
                "/api/auth/sign-in",
                &format!(r#"{{"username":"admin","password":"{}"}}"#, self.password),
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        cookie_of(&res)
    }

    /// Keeps a picture at the file the server fetches a scan's small copy to, the way the proxy
    /// would, so the ask about that scan stands on the cache and never goes to Google.
    fn keep(&self, id: &str) {
        let url = images::mpc_address(id, Some(64));
        let file = images::cache_path(&self.state.data.join("img"), &url);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, [0xFF, 0xD8, 0xFF, 0xE0]).unwrap();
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

fn get(path: &str, cookie: &str) -> Request<Body> {
    Request::builder()
        .uri(path)
        .header(header::COOKIE, cookie)
        .body(Body::empty())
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

/// The first-available ask as it goes out; answers the status and the body's text.
async fn ask(instance: &Instance, cookie: &str, cards: serde_json::Value) -> (StatusCode, String) {
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/mpc/first-available",
                &serde_json::json!({ "cards": cards }).to_string(),
            ),
            cookie,
        ))
        .await;
    let status = res.status();
    (status, text(res).await)
}

#[tokio::test]
async fn the_ask_answers_the_first_scan_of_each_card_that_can_be_had() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance.keep("a");
    instance.keep("b");
    // Each card answers its first kept scan, in the order the cards were asked for; the second
    // card's scan is the one the first card did not need.
    let (status, body) = ask(&instance, &cookie, serde_json::json!([["a", "b"], ["b"]])).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let body: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body["found"], serde_json::json!(["a", "b"]));
}

#[tokio::test]
async fn the_ask_answers_null_for_a_card_with_no_scans_to_try() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance.keep("a");
    let (status, body) = ask(&instance, &cookie, serde_json::json!([[], ["a"]])).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let body: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body["found"], serde_json::json!([null, "a"]));
}

#[tokio::test]
async fn the_ask_holds_five_cards_and_six_scans_each() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // The cap stands at the edge: five cards of six scans each answer, the kept first scan of
    // each. A sixth card, or a seventh scan, is refused.
    for i in 0..5 {
        instance.keep(&format!("k{i}"));
    }
    let five = (0..5)
        .map(|i| serde_json::json!([format!("k{i}"), "s1", "s2", "s3", "s4", "s5"]))
        .collect::<Vec<_>>();
    let (status, body) = ask(&instance, &cookie, serde_json::json!(five)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let body: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        body["found"],
        serde_json::json!(["k0", "k1", "k2", "k3", "k4"])
    );
    let six = (0..6)
        .map(|i| serde_json::json!([format!("k{}", i % 5)]))
        .collect::<Vec<_>>();
    let (status, _) = ask(&instance, &cookie, serde_json::json!(six)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let seven = serde_json::json!(["a", "b", "c", "d", "e", "f", "g"]);
    let (status, _) = ask(&instance, &cookie, serde_json::json!([seven])).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_ask_refuses_an_id_that_is_no_scan_id() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    // Letters, digits, `-` and `_` only, and never the word the answer uses for busy.
    for bad in ["a b", "a.b", "a/b", "a\tb", "busy", "BUSY", ""] {
        let (status, _) = ask(&instance, &cookie, serde_json::json!([[bad]])).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    // A good id stands: one kept at its file, so the ask never goes to Google.
    instance.keep("ok-1");
    let (status, _) = ask(&instance, &cookie, serde_json::json!([["ok-1"]])).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn the_ask_needs_a_session() {
    let instance = Instance::new().await;
    let res = instance
        .send(write(
            Method::POST,
            "/api/mpc/first-available",
            r#"{"cards":[[]]}"#,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

async fn bytes(res: axum::response::Response) -> Vec<u8> {
    res.into_body().collect().await.unwrap().to_bytes().to_vec()
}

#[tokio::test]
async fn both_address_forms_answer_the_same_picture_from_the_same_kept_file() {
    let instance = Instance::new().await;
    let cookie = instance.sign_in().await;
    instance.keep("abc");
    let mut answers = Vec::new();
    for path in ["/img/mpc/abc?w=64", "/img/mpc/abc.jpg?w=64"] {
        let res = instance.send(get(path, &cookie)).await;
        assert_eq!(res.status(), StatusCode::OK, "{path}");
        answers.push(bytes(res).await);
    }
    // The plain id and the one with the picture's ending are the same picture.
    assert_eq!(answers[0], answers[1]);
    assert_eq!(answers[0].len(), 4);
}
