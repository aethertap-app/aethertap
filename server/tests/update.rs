//! The notice of a newer Aethertap: the newest GitHub release beside the server's own version. No
//! test reaches GitHub: its answer stands in the outside cache under the key the handler fetches
//! with, fresh for an hour, so the handler reads it and asks nothing outside.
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

/// The address the handler asks, built the way the handler builds it.
const RELEASES: &str = "https://api.github.com/repos/aethertap-app/aethertap/releases/latest";

/// The cache key a GET request stands under, as the outside cache keeps it: the method, a space,
/// the URL.
fn cache_key(method: &str, url: &str) -> String {
    let mut h = Sha256::new();
    h.update(method.as_bytes());
    h.update(b" ");
    h.update(url);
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
    /// Stands the newest release in the cache, fresh for an hour.
    async fn seed_release(&self, release: &Value) {
        sqlx::query(
            "INSERT OR REPLACE INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('github', ?, ?, 1, ?)",
        )
        .bind(cache_key("GET", RELEASES))
        .bind(release.to_string())
        .bind(time::now() + 3600)
        .execute(&self.state.db)
        .await
        .unwrap();
    }
    /// The update notice as the cookie's user is answered it: its status and its body.
    async fn notice(&self, cookie: &str) -> (StatusCode, Value) {
        let res = self.send(get("/api/update", Some(cookie))).await;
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

/// A release as GitHub answers it.
fn release(tag: &str, draft: bool, prerelease: bool, body: Option<&str>) -> Value {
    let mut v = json!({
        "tag_name": tag,
        "draft": draft,
        "prerelease": prerelease,
    });
    if let Some(body) = body {
        v["body"] = json!(body);
    }
    v
}

#[tokio::test]
async fn an_admin_gets_the_newer_version_and_its_notes() {
    let instance = Instance::new().await;
    instance
        .seed_release(&release(
            "v99.0.0",
            false,
            false,
            Some("What changed:\n- **First** note\n* Second `note`\n- A third\n"),
        ))
        .await;
    let admin = instance.sign_in().await;
    let (status, body) = instance.notice(&admin).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["version"], json!("99.0.0"));
    assert_eq!(
        body["notes"],
        json!(["First note", "Second note", "A third"])
    );
}

#[tokio::test]
async fn a_newer_release_without_a_body_gives_no_notes() {
    let instance = Instance::new().await;
    instance
        .seed_release(&release("v99.0.0", false, false, None))
        .await;
    let admin = instance.sign_in().await;
    let (status, body) = instance.notice(&admin).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["version"], json!("99.0.0"));
    assert_eq!(body["notes"], json!([]));
}

#[tokio::test]
async fn a_user_who_is_no_admin_is_refused() {
    let instance = Instance::new().await;
    instance
        .seed_release(&release("v99.0.0", false, false, None))
        .await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let res = instance.send(get("/api/update", Some(&gus))).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(text(res).await.contains("Only the admin can change this"));
    // The admin is answered; the refusal is the admin guard, not a missing release.
    let (status, body) = instance.notice(&admin).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["version"], json!("99.0.0"));
}

#[tokio::test]
async fn nothing_newer_answers_null() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    // The server's own version, and an older one, and a draft, and a prerelease, and a tag that is
    // not a plain version: each answers nothing.
    for tag in [
        format!("v{}", aethertap::identity::VERSION),
        "v0.0.1".to_owned(),
    ] {
        instance
            .seed_release(&release(&tag, false, false, None))
            .await;
        let (status, body) = instance.notice(&admin).await;
        assert_eq!(status, StatusCode::OK, "{tag}");
        assert!(body.is_null(), "{tag} answered {body}");
    }
    for (tag, draft, prerelease) in [
        ("v99.0.0", true, false),
        ("v99.0.0", false, true),
        ("v1", false, false),
        ("1.2.3.4", false, false),
        ("release", false, false),
    ] {
        instance
            .seed_release(&release(tag, draft, prerelease, None))
            .await;
        let (status, body) = instance.notice(&admin).await;
        assert_eq!(status, StatusCode::OK, "{tag}");
        assert!(body.is_null(), "{tag} answered {body}");
    }
}
