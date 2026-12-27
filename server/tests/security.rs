//! Aethertap's access rules, proven against the real router.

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
use tempfile::TempDir;
use tower::ServiceExt;

struct Instance {
    _dir: TempDir,
    state: AppState,
    password: String,
}

impl Instance {
    /// A fresh install whose admin account has a random password, still marked as the one-time
    /// password when `one_time` is set.
    async fn new(one_time: bool) -> Self {
        let dir = TempDir::new().unwrap();
        let state = aethertap::start(dir.path()).await.unwrap();
        let password = common::password();
        let hash: PasswordHash = Argon2::default()
            .hash_password(password.as_bytes())
            .unwrap();
        sqlx::query("UPDATE users SET password_hash = ?, must_change = ? WHERE id = 1")
            .bind(hash.to_string())
            .bind(i64::from(one_time))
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

    /// The admin creates `username`; returns their id and one-time password.
    async fn create_user(&self, admin: &str, username: &str) -> (i64, String) {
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
        let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
        (
            body["id"].as_i64().unwrap(),
            body["one_time_password"].as_str().unwrap().to_owned(),
        )
    }

    /// A signed in user of this name, with their own password already set.
    async fn member(&self, admin: &str, username: &str, password: &str) -> String {
        let (_, otp) = self.create_user(admin, username).await;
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

    /// The admin creates `username` in role `role_id`; returns their id and one-time password.
    async fn create_user_role(&self, admin: &str, username: &str, role_id: i64) -> (i64, String) {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/users",
                    &format!(r#"{{"username":"{username}","role_id":{role_id}}}"#),
                ),
                admin,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
        (
            body["id"].as_i64().unwrap(),
            body["one_time_password"].as_str().unwrap().to_owned(),
        )
    }

    /// A signed in user of this name in this role, with their own password already set.
    async fn member_role(
        &self,
        admin: &str,
        username: &str,
        password: &str,
        role_id: i64,
    ) -> String {
        let (_, otp) = self.create_user_role(admin, username, role_id).await;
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

    /// The admin adds a custom role; returns its id.
    async fn create_role(&self, admin: &str, name: &str) -> i64 {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/roles",
                    &format!(r#"{{"name":"{name}"}}"#),
                ),
                admin,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
    }

    /// A deck of this name for the cookie's user; returns its id.
    async fn new_deck(&self, cookie: &str, name: &str) -> i64 {
        let res = self
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/decks",
                    &format!(r#"{{"name":"{name}"}}"#),
                ),
                cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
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

/// The id the users list carries for this username.
async fn user_id(instance: &Instance, admin: &str, username: &str) -> i64 {
    let list = text(instance.send(get("/api/users", Some(admin))).await).await;
    let users: serde_json::Value = serde_json::from_str(&list).unwrap();
    users
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["username"] == username)
        .unwrap()["id"]
        .as_i64()
        .unwrap()
}

#[tokio::test]
async fn every_route_but_the_open_ones_refuses_without_a_session() {
    let instance = Instance::new(false).await;
    let (_, description) = http::api().split_for_parts();
    let mut checked = 0;
    for (path, item) in &description.paths.paths {
        let concrete: String = path
            .split('/')
            .map(|seg| if seg.starts_with('{') { "1" } else { seg })
            .collect::<Vec<_>>()
            .join("/");
        let methods = [
            (Method::GET, item.get.is_some()),
            (Method::POST, item.post.is_some()),
            (Method::PUT, item.put.is_some()),
            (Method::PATCH, item.patch.is_some()),
            (Method::DELETE, item.delete.is_some()),
        ];
        for (method, present) in methods {
            if !present {
                continue;
            }
            let open = http::OPEN.iter().any(|(m, p)| *m == method && p == path);
            let res = instance.send(write(method.clone(), &concrete, "{}")).await;
            if open {
                assert_ne!(
                    res.status(),
                    StatusCode::UNAUTHORIZED,
                    "{method} {path} is open"
                );
            } else {
                assert_eq!(
                    res.status(),
                    StatusCode::UNAUTHORIZED,
                    "{method} {path} answered without a session"
                );
            }
            checked += 1;
        }
    }
    assert!(checked >= 10, "the route list looks empty");
    // Anything else under /api, and the API description, need a session too.
    for path in ["/api/openapi.json", "/api/nothing-here", "/img/anything"] {
        assert_eq!(
            instance.send(get(path, None)).await.status(),
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
    }
}

#[tokio::test]
async fn a_write_without_the_header_is_refused() {
    let instance = Instance::new(false).await;
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/sign-in")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(format!(
            r#"{{"username":"admin","password":"{}"}}"#,
            instance.password
        )))
        .unwrap();
    assert_eq!(instance.send(req).await.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn oversized_and_chunked_bodies_are_refused_unread() {
    let instance = Instance::new(false).await;
    let big = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/sign-in")
        .header(CSRF_HEADER, "1")
        .header(header::CONTENT_LENGTH, (http::BODY_CAP + 1).to_string())
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        instance.send(big).await.status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let chunked = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/sign-in")
        .header(CSRF_HEADER, "1")
        .header(header::TRANSFER_ENCODING, "chunked")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        instance.send(chunked).await.status(),
        StatusCode::LENGTH_REQUIRED
    );
}

#[tokio::test]
async fn the_one_time_password_only_sets_another() {
    let instance = Instance::new(true).await;
    let cookie = instance.sign_in().await;
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    // The strength probe, what the bar on this screen asks, is on the allow list too.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                &format!(r#"{{"candidate":"{}"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let set = with_cookie(
        write(
            Method::POST,
            "/api/auth/password",
            &format!(r#"{{"new":"{}"}}"#, common::password()),
        ),
        &cookie,
    );
    let res = instance.send(set).await;
    assert_eq!(res.status(), StatusCode::OK);
    let fresh = cookie_of(&res);
    // Setting it ended every other session, the one-time session included.
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&fresh)))
            .await
            .status(),
        StatusCode::OK
    );
    // The first password is claimed once.
    let again = with_cookie(
        write(
            Method::POST,
            "/api/auth/password",
            &format!(r#"{{"new":"{}"}}"#, common::password()),
        ),
        &fresh,
    );
    assert_eq!(instance.send(again).await.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_wrong_password_is_refused_and_counted() {
    let instance = Instance::new(false).await;
    let wrong = || {
        write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"admin","password":"{}"}}"#,
                common::password()
            ),
        )
    };
    for _ in 0..6 {
        let res = instance.send(wrong()).await;
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        assert!(res.headers().get(header::SET_COOKIE).is_none());
    }
    // The first waits are seconds long and count from an attempt's start, so on a busy computer one
    // can be over before the next attempt; they double each time.
    let mut res = instance.send(wrong()).await;
    for _ in 0..5 {
        if res.status() == StatusCode::TOO_MANY_REQUESTS {
            break;
        }
        res = instance.send(wrong()).await;
    }
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(res.headers().contains_key(header::RETRY_AFTER));
}

#[tokio::test]
async fn the_cookie_is_secure_exactly_behind_https() {
    let instance = Instance::new(false).await;
    let body = format!(
        r#"{{"username":"admin","password":"{}"}}"#,
        instance.password
    );
    let plain = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    let plain_cookie = plain.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(
        plain_cookie.contains("HttpOnly")
            && plain_cookie.contains("SameSite=Lax")
            && plain_cookie.contains("Path=/")
    );
    assert!(!plain_cookie.contains("Secure"));
    let mut proxied = write(Method::POST, "/api/auth/sign-in", &body);
    proxied
        .headers_mut()
        .insert("x-forwarded-proto", "https".parse().unwrap());
    let secure = instance.send(proxied).await;
    assert!(
        secure.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Secure")
    );
}

#[tokio::test]
async fn signing_out_everywhere_ends_every_session() {
    let instance = Instance::new(false).await;
    let a = instance.sign_in().await;
    let b = instance.sign_in().await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/sign-out-everywhere", "{}"),
            &a,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    for c in [a, b] {
        assert_eq!(
            instance.send(get("/api/settings", Some(&c))).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn there_is_no_docs_page_and_answers_carry_the_headers() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    for path in ["/api/docs", "/api/swagger-ui", "/api/redoc"] {
        assert_eq!(
            instance.send(get(path, Some(&cookie))).await.status(),
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }
    let api = instance.send(get("/api/health", None)).await;
    assert_eq!(api.headers()["x-content-type-options"], "nosniff");
    assert_eq!(api.headers()[header::REFERRER_POLICY], "same-origin");
    let page = instance.send(get("/", None)).await;
    let csp = page.headers()[header::CONTENT_SECURITY_POLICY]
        .to_str()
        .unwrap();
    for rule in [
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval';",
    ] {
        assert!(csp.contains(rule), "{rule}");
    }
    assert!(
        !page
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
    );
    // Only an answer over https tells the browser to stay on https.
    let hsts = header::STRICT_TRANSPORT_SECURITY;
    assert!(!page.headers().contains_key(&hsts));
    let mut req = get("/", None);
    req.headers_mut()
        .insert("x-forwarded-proto", "https".parse().unwrap());
    assert!(instance.send(req).await.headers().contains_key(&hsts));
}

/// Moves this session's clock back by `days`, as if it had been made and last pushed back then.
async fn age_session(instance: &Instance, created_days_ago: f64, refreshed_days_ago: f64) {
    let now = aethertap::time::now();
    #[allow(clippy::cast_possible_truncation)]
    let ago = |days: f64| now - (days * 86_400.0) as i64;
    sqlx::query("UPDATE sessions SET created_at = ?, refreshed_at = ?, expires_at = ?")
        .bind(ago(created_days_ago))
        .bind(ago(refreshed_days_ago))
        .bind(ago(refreshed_days_ago) + 30 * 86_400)
        .execute(&instance.state.db)
        .await
        .unwrap();
}

async fn expires_at(instance: &Instance) -> i64 {
    sqlx::query_scalar("SELECT expires_at FROM sessions")
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_session_is_pushed_back_at_most_once_a_day() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    // Used within the day: nothing changes and no cookie is sent.
    age_session(&instance, 0.5, 0.5).await;
    let before = expires_at(&instance).await;
    let res = instance.send(get("/api/settings", Some(&cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get(header::SET_COOKIE).is_none());
    assert_eq!(expires_at(&instance).await, before);
    // Used a day and more later: pushed back to 30 days from now, with a fresh cookie.
    age_session(&instance, 2.0, 2.0).await;
    let res = instance.send(get("/api/settings", Some(&cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get(header::SET_COOKIE).is_some());
    let pushed = expires_at(&instance).await;
    assert!((pushed - (aethertap::time::now() + 30 * 86_400)).abs() <= 5);
}

#[tokio::test]
async fn a_session_never_outlives_ninety_days() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    // Made 89.5 days ago: pushing back stops at 90 days from sign in.
    age_session(&instance, 89.5, 2.0).await;
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::OK
    );
    let created: i64 = sqlx::query_scalar("SELECT created_at FROM sessions")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(expires_at(&instance).await, created + 90 * 86_400);
    // Past its life, it no longer signs in.
    sqlx::query("UPDATE sessions SET expires_at = ?")
        .bind(aethertap::time::now() - 1)
        .execute(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn settings_refuse_unknown_keys_and_bad_values() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    let put = |json: &str| with_cookie(write(Method::PUT, "/api/settings", json), &cookie);
    assert_eq!(
        instance.send(put(r#"{"nope":1}"#)).await.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance.send(put(r#"{"species":"lesser"}"#)).await.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance
            .send(put(r#"{"auto_tokens":"yes"}"#))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    let ok = instance.send(put(r#"{"auto_tokens":false}"#)).await;
    assert_eq!(ok.status(), StatusCode::OK);
    let body = text(ok).await;
    assert!(body.contains(r#""auto_tokens":false"#), "{body}");
}

#[tokio::test]
async fn a_body_past_a_mebibyte_or_of_no_stated_length_is_refused() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    for (name, value, status) in [
        (
            header::CONTENT_LENGTH,
            "2097152",
            StatusCode::PAYLOAD_TOO_LARGE,
        ),
        (
            header::TRANSFER_ENCODING,
            "chunked",
            StatusCode::LENGTH_REQUIRED,
        ),
    ] {
        let req = Request::builder()
            .method(Method::PATCH)
            .uri("/api/prints/1")
            .header(CSRF_HEADER, "1")
            .header(header::COOKIE, cookie.as_str())
            .header(name, value)
            .body(Body::empty())
            .unwrap();
        assert_eq!(instance.send(req).await.status(), status);
    }
}

#[tokio::test]
async fn expired_sessions_are_deleted_and_live_and_held_ones_left() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    let admin_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'admin'")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let at = aethertap::time::now();
    // A session past its expiry, and one still within it but held for two factor: a sign in
    // that has not finished yet.
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at, totp_due)
         VALUES ('spent-session', ?, 1, 1, ?, 1), ('held-sign-in', ?, ?, ?, ?, 1)",
    )
    .bind(admin_id)
    .bind(at - 10)
    .bind(admin_id)
    .bind(at)
    .bind(at)
    .bind(at + 3600)
    .execute(&instance.state.db)
    .await
    .unwrap();
    let deleted = aethertap::auth::expire_sessions(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(deleted, 1);
    // The past-expiry session is gone.
    let spent: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE token_hash = 'spent-session'")
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(spent, 0);
    // The held sign in, still within its life, is left.
    let held: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE token_hash = 'held-sign-in'")
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(held, 1);
    // The live web session still works.
    let res = instance.send(get("/api/settings", Some(&cookie))).await;
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn a_device_whose_session_has_expired_is_not_listed() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    sign_in_with_device(&instance, "admin", &instance.password, "Pixel 10").await;
    let res = instance.send(get("/api/devices", Some(&admin))).await;
    let list: Vec<serde_json::Value> = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.len(), 1);
    // The device's session passes its expiry; its cookie no longer signs in, so the
    // device is no longer listed. The admin's own session is untouched.
    sqlx::query(
        "UPDATE sessions SET expires_at = 1
         WHERE token_hash IN (SELECT token_hash FROM devices)",
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    let res = instance.send(get("/api/devices", Some(&admin))).await;
    let list: Vec<serde_json::Value> = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.len(), 0);
    let res = instance.send(get("/api/settings", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_default_preset_is_locked_and_a_copy_is_free() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    let list = text(instance.send(get("/api/presets", Some(&cookie))).await).await;
    let presets: serde_json::Value = serde_json::from_str(&list).unwrap();
    let default = &presets[0];
    assert_eq!(
        (default["name"].as_str(), default["locked"].as_bool()),
        (Some("Default"), Some(true)),
        "{list}"
    );
    let id = default["id"].as_i64().unwrap();
    let body = serde_json::json!({ "name": "Default", "sheet": default["sheet"] }).to_string();
    // Never saved over or deleted, even with a second preset beside it.
    let copy = serde_json::json!({ "name": "Default copy", "sheet": default["sheet"] }).to_string();
    let made = instance
        .send(with_cookie(
            write(Method::POST, "/api/presets", &copy),
            &cookie,
        ))
        .await;
    assert_eq!(made.status(), StatusCode::OK);
    let at = format!("/api/presets/{id}");
    assert_eq!(
        instance
            .send(with_cookie(write(Method::PUT, &at, &body), &cookie))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance
            .send(with_cookie(write(Method::DELETE, &at, ""), &cookie))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    // The copy is free: it saves and deletes.
    let list: serde_json::Value = serde_json::from_str(&text(made).await).unwrap();
    let free = list
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "Default copy")
        .unwrap();
    assert_eq!(free["locked"].as_bool(), Some(false));
    let at = format!("/api/presets/{}", free["id"]);
    let renamed = serde_json::json!({ "name": "mine", "sheet": default["sheet"] }).to_string();
    assert_eq!(
        instance
            .send(with_cookie(write(Method::PUT, &at, &renamed), &cookie))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        instance
            .send(with_cookie(write(Method::DELETE, &at, ""), &cookie))
            .await
            .status(),
        StatusCode::OK
    );
}

/// The names and locked flags of every preset `cookie` sees, in the order the list answers.
async fn preset_names(instance: &Instance, cookie: &str) -> Vec<(String, bool)> {
    let body = text(instance.send(get("/api/presets", Some(cookie))).await).await;
    let list: serde_json::Value = serde_json::from_str(&body).unwrap();
    list.as_array()
        .unwrap()
        .iter()
        .map(|p| {
            (
                p["name"].as_str().unwrap().to_owned(),
                p["locked"].as_bool().unwrap(),
            )
        })
        .collect()
}

/// Makes a preset named `name` from the sheet of the first preset `cookie` sees; answers its id.
async fn make_preset(instance: &Instance, cookie: &str, name: &str) -> i64 {
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/presets", Some(cookie))).await).await)
            .unwrap();
    let body = serde_json::json!({ "name": name, "sheet": list[0]["sheet"] }).to_string();
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/presets", &body),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let made: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    made.as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == name)
        .unwrap()["id"]
        .as_i64()
        .unwrap()
}

#[tokio::test]
async fn presets_belong_to_their_maker() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    // The Default preset is everyone's, and the only one at first.
    assert_eq!(
        preset_names(&instance, &gus).await,
        vec![("Default".to_owned(), true)]
    );
    // A non-admin makes their own, and sees it beside Default, not the admin's.
    make_preset(&instance, &gus, "Gus sheet").await;
    assert_eq!(
        preset_names(&instance, &gus).await,
        vec![
            ("Default".to_owned(), true),
            ("Gus sheet".to_owned(), false)
        ]
    );
    make_preset(&instance, &admin, "Admin sheet").await;
    assert_eq!(
        preset_names(&instance, &admin).await,
        vec![
            ("Admin sheet".to_owned(), false),
            ("Default".to_owned(), true)
        ]
    );
    assert_eq!(
        preset_names(&instance, &gus).await,
        vec![
            ("Default".to_owned(), true),
            ("Gus sheet".to_owned(), false)
        ]
    );
    // Two users may use the same name; one user may not; nobody takes Default, any case.
    make_preset(&instance, &gus, "Same").await;
    make_preset(&instance, &admin, "Same").await;
    for name in ["Same", "default", "DeFaUlT"] {
        let body = serde_json::json!({ "name": name, "sheet": {} }).to_string();
        let res = instance
            .send(with_cookie(
                write(Method::POST, "/api/presets", &body),
                &gus,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{name}");
        assert!(
            text(res)
                .await
                .contains("You already have a preset with this name"),
            "{name}"
        );
    }
}

#[tokio::test]
async fn another_users_preset_answers_as_if_it_did_not_exist() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let admin_preset = make_preset(&instance, &admin, "Admin sheet").await;
    let gus_preset = make_preset(&instance, &gus, "Gus sheet").await;
    // Another user's preset answers 404 everywhere: changed, deleted, applied on a print.
    let at = format!("/api/presets/{admin_preset}");
    let change = serde_json::json!({ "name": "hijack", "sheet": {} }).to_string();
    assert_eq!(
        instance
            .send(with_cookie(write(Method::PUT, &at, &change), &gus))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        instance
            .send(with_cookie(write(Method::DELETE, &at, ""), &gus))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // A print of Gus's: the admin's preset is refused, his own goes through.
    let gus_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'gus'")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO prints (deck_id, name, sheet, slots, created_at, updated_at, user_id)
         VALUES (NULL, 'Gus print', (SELECT sheet FROM presets WHERE locked = 1), '[]', 1, 1, ?)",
    )
    .bind(gus_id)
    .execute(&instance.state.db)
    .await
    .unwrap();
    let print: i64 = sqlx::query_scalar("SELECT MAX(id) FROM prints")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    let patch = |p: i64| serde_json::json!({ "preset_id": p }).to_string();
    assert_eq!(
        instance
            .send(with_cookie(
                write(
                    Method::PATCH,
                    &format!("/api/prints/{print}"),
                    &patch(admin_preset)
                ),
                &gus
            ))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(
                    Method::PATCH,
                    &format!("/api/prints/{print}"),
                    &patch(gus_preset)
                ),
                &gus
            ))
            .await
            .status(),
        StatusCode::OK
    );
    // His own he deletes, and Default stays: the locked rule keeps it, not a count.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, &format!("/api/presets/{gus_preset}"), ""),
                &gus
            ))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        preset_names(&instance, &gus).await,
        vec![("Default".to_owned(), true)]
    );
    let default_id: i64 = sqlx::query_scalar("SELECT id FROM presets WHERE locked = 1")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    for cookie in [&gus, &admin] {
        assert_eq!(
            instance
                .send(with_cookie(
                    write(Method::DELETE, &format!("/api/presets/{default_id}"), ""),
                    cookie
                ))
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
}

#[tokio::test]
async fn unknown_username_and_wrong_password_answer_alike() {
    let instance = Instance::new(false).await;
    let unknown = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"nobody","password":"{}"}}"#,
                common::password()
            ),
        ))
        .await;
    let wrong = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"admin","password":"{}"}}"#,
                common::password()
            ),
        ))
        .await;
    assert_eq!(unknown.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(unknown.status(), wrong.status());
    let said = text(unknown).await;
    assert_eq!(said, text(wrong).await);
    assert_eq!(said, r#"{"error":"Wrong username or password"}"#);
}

/// Every route that reaches one of the owner's rows, as a second user must be refused each.
fn owner_rows_routes(deck: i64, print: i64) -> Vec<(Method, String, &'static str)> {
    vec![
        (Method::GET, format!("/api/decks/{deck}"), ""),
        (
            Method::PATCH,
            format!("/api/decks/{deck}"),
            r#"{"name":"stolen"}"#,
        ),
        (Method::DELETE, format!("/api/decks/{deck}"), ""),
        (
            Method::POST,
            format!("/api/decks/{deck}/import"),
            r#"{"text":""}"#,
        ),
        (
            Method::POST,
            format!("/api/decks/{deck}/compare"),
            r#"{"text":"1 Sol Ring"}"#,
        ),
        (Method::POST, format!("/api/decks/{deck}/tokens"), ""),
        (Method::PATCH, format!("/api/decks/{deck}/cards/1"), "{}"),
        (Method::DELETE, format!("/api/decks/{deck}/cards/1"), ""),
        (Method::DELETE, format!("/api/decks/{deck}/misses/1"), ""),
        (Method::GET, format!("/api/decks/{deck}/combos"), ""),
        (Method::GET, format!("/api/prints/{print}"), ""),
        (Method::PATCH, format!("/api/prints/{print}"), "{}"),
        (Method::DELETE, format!("/api/prints/{print}"), ""),
        (Method::GET, format!("/api/prints/{print}/export-plan"), ""),
        (Method::POST, format!("/api/prints/{print}/exported"), ""),
        (Method::POST, format!("/api/print-queue/{print}"), ""),
        (Method::GET, format!("/api/prints/{print}/recipients"), ""),
        (
            Method::POST,
            format!("/api/prints/{print}/send"),
            r#"{"user_id":1}"#,
        ),
        (
            Method::POST,
            format!("/api/received-prints/{print}/accept"),
            "",
        ),
        (
            Method::POST,
            format!("/api/received-prints/{print}/refuse"),
            "",
        ),
        (Method::DELETE, format!("/api/print-queue/{print}"), ""),
    ]
}
#[tokio::test]
async fn a_second_user_cannot_reach_the_owners_rows() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Secret").await;
    let print = {
        let res = instance
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/prints",
                    &format!(r#"{{"deck_id":{deck}}}"#),
                ),
                &owner,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let other = instance.member(&owner, "dana", &common::password()).await;
    // The deck is not in their list.
    let decks = text(instance.send(get("/api/decks", Some(&other))).await).await;
    assert!(!decks.contains("Secret"), "{decks}");
    // The deck itself reads to them; every other route of the owner's rows answers 404,
    // exactly like an id that does not exist.
    for (method, path, body) in owner_rows_routes(deck, print) {
        let req = with_cookie(write(method.clone(), &path, body), &other);
        let status = instance.send(req).await.status();
        if method == Method::GET && path == format!("/api/decks/{deck}") {
            assert_eq!(
                status,
                StatusCode::OK,
                "GET {path} reads another user's deck"
            );
        } else {
            assert_eq!(status, StatusCode::NOT_FOUND, "{method} {path}");
        }
    }
    // A print of a deck they do not own is a 404 too.
    let req = with_cookie(
        write(
            Method::POST,
            "/api/prints",
            &format!(r#"{{"deck_id":{deck}}}"#),
        ),
        &other,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::NOT_FOUND);
    // The owner's rows are untouched.
    assert_eq!(
        instance
            .send(get(&format!("/api/decks/{deck}"), Some(&owner)))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        instance
            .send(get(&format!("/api/prints/{print}"), Some(&owner)))
            .await
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_print_queue_is_each_users_own() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Queued").await;
    let print_a = new_queued_print(&instance, &owner, deck).await;
    let print_b = new_queued_print(&instance, &owner, deck).await;
    // The queue holds the queued prints, oldest added first, whatever their ids.
    add_to_queue(&instance, &owner, print_b).await;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    add_to_queue(&instance, &owner, print_a).await;
    assert_eq!(queue_ids(&instance, &owner).await, vec![print_b, print_a]);
    // Adding one already queued keeps one place in it, in its place.
    add_to_queue(&instance, &owner, print_b).await;
    assert_eq!(queue_ids(&instance, &owner).await, vec![print_b, print_a]);
    // Another user's queue is their own: the owner's prints are not in it.
    let other = instance.member(&owner, "dana", &common::password()).await;
    assert!(
        queue_ids(&instance, &other).await.is_empty(),
        "the other user's queue is empty"
    );
    // Removing takes a print out of the queue.
    let req = with_cookie(
        write(Method::DELETE, &format!("/api/print-queue/{print_b}"), ""),
        &owner,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::OK);
    assert_eq!(queue_ids(&instance, &owner).await, vec![print_a]);
    // Deleting a print drops it from the queue too.
    let req = with_cookie(
        write(Method::DELETE, &format!("/api/prints/{print_a}"), ""),
        &owner,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::OK);
    assert!(
        queue_ids(&instance, &owner).await.is_empty(),
        "the deleted print left the queue"
    );
}

/// A print of `deck` for the cookie's user, with one card that has art; returns its id.
async fn new_queued_print(instance: &Instance, cookie: &str, deck: i64) -> i64 {
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/prints",
                &format!(r#"{{"deck_id":{deck}}}"#),
            ),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let print = serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()["id"]
        .as_i64()
        .unwrap();
    sqlx::query(
        "INSERT OR IGNORE INTO cards (scryfall_id, oracle_id, name, data, fetched_at)
         VALUES ('queued-card', 'queued-oracle', 'Sol Ring', '{\"name\":\"Sol Ring\"}', 1)",
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    sqlx::query("UPDATE prints SET slots = ? WHERE id = ?")
        .bind(r#"[{"card":"queued-card","art":{"id":"a","name":"a","dpi":600,"source":"s"}}]"#)
        .bind(print)
        .execute(&instance.state.db)
        .await
        .unwrap();
    print
}

/// Adds `print` to the cookie's user's queue; the add answers OK.
async fn add_to_queue(instance: &Instance, cookie: &str, print: i64) {
    let req = with_cookie(
        write(Method::POST, &format!("/api/print-queue/{print}"), ""),
        cookie,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::OK);
}

/// The cookie's user's queue: the print ids in it, oldest added first.
async fn queue_ids(instance: &Instance, cookie: &str) -> Vec<i64> {
    let body = text(instance.send(get("/api/print-queue", Some(cookie))).await).await;
    let queue: serde_json::Value = serde_json::from_str(&body).unwrap();
    queue
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_i64().unwrap())
        .collect()
}

#[tokio::test]
async fn only_the_admin_changes_settings_users_feeds_and_backups() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let member = instance.member(&owner, "gus", &common::password()).await;
    // Reading is open to every signed in user. Presets belong to their makers and are made by
    // any of them, so they are not in the refused list below.
    for path in ["/api/settings", "/api/presets"] {
        assert_eq!(
            instance.send(get(path, Some(&member))).await.status(),
            StatusCode::OK,
            "{path}"
        );
    }
    let cases: Vec<(Method, String, String)> = vec![
        (
            Method::PUT,
            "/api/settings".to_owned(),
            r#"{"auto_tokens":false}"#.to_owned(),
        ),
        (Method::GET, "/api/users".to_owned(), String::new()),
        (
            Method::POST,
            "/api/users".to_owned(),
            r#"{"username":"eve"}"#.to_owned(),
        ),
        (Method::POST, "/api/users/1/reset".to_owned(), String::new()),
        (Method::DELETE, "/api/users/1".to_owned(), String::new()),
        // The news feeds are the admin's too, reading included: a feed's address is the
        // admin's own.
        (Method::GET, "/api/feeds".to_owned(), String::new()),
        (
            Method::POST,
            "/api/feeds".to_owned(),
            r#"{"url":"https://example.com/x"}"#.to_owned(),
        ),
        (
            Method::PATCH,
            "/api/feeds/1".to_owned(),
            r#"{"enabled":true}"#.to_owned(),
        ),
        (Method::DELETE, "/api/feeds/1".to_owned(), String::new()),
        // The backups are the admin's too, reading included.
        (Method::GET, "/api/backups".to_owned(), String::new()),
        (
            Method::PUT,
            "/api/backups".to_owned(),
            r#"{"keep":3}"#.to_owned(),
        ),
        (Method::POST, "/api/backups".to_owned(), String::new()),
        (Method::GET, "/api/backups/1".to_owned(), String::new()),
        (Method::DELETE, "/api/backups/1".to_owned(), String::new()),
        (
            Method::POST,
            "/api/backups/restore".to_owned(),
            String::new(),
        ),
    ];
    for (method, path, body) in cases {
        let req = with_cookie(write(method.clone(), &path, &body), &member);
        let res = instance.send(req).await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{method} {path}");
        assert!(
            text(res).await.contains("Only the admin can change this"),
            "{method} {path}"
        );
    }
}

#[tokio::test]
async fn a_created_users_one_time_password_only_sets_a_password() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (id, otp) = instance.create_user(&admin, "hana").await;
    assert!(id > 1, "only user 1 is the admin");
    let cookie = instance.sign_in_as("hana", &otp).await;
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    // The strength probe, what the bar on this screen asks, is on the allow list too.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                &format!(r#"{{"candidate":"{}"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let fresh = cookie_of(&res);
    // Setting it ended every other session of theirs, the one-time session included.
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&fresh)))
            .await
            .status(),
        StatusCode::OK
    );
    // The one-time password is claimed once.
    let again = with_cookie(
        write(
            Method::POST,
            "/api/auth/password",
            &format!(r#"{{"new":"{}"}}"#, common::password()),
        ),
        &fresh,
    );
    assert_eq!(instance.send(again).await.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_strength_route_judges_without_storing() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let ask = |candidate: &str| {
        with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                &format!(r#"{{"candidate":"{candidate}"}}"#),
            ),
            &admin,
        )
    };
    let res = instance.send(ask("aethertap aethertap aethertap")).await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert!(body["score"].as_u64().unwrap() < 3);
    assert!(
        body["problems"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p.as_str().unwrap().contains("aethertap"))
    );
    let res = instance.send(ask("woven slate violets! 42")).await;
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert!(body["score"].as_u64().unwrap() >= 4);
    assert!(body["problems"].as_array().is_some_and(Vec::is_empty));
    // The candidate was judged and gone: it signed nobody in.
    let res = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            r#"{"username":"admin","password":"woven slate violets! 42"}"#,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_server_refuses_a_weak_password_wherever_it_is_chosen() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (_, otp) = instance.create_user(&admin, "gus").await;
    let cookie = instance.sign_in_as("gus", &otp).await;
    let too_long = "a".repeat(1025) + "!";
    // Each refusal says in plain words what is wrong.
    for (candidate, words) in [
        ("violets! 42", "12 characters"),
        ("WovenSlateViolets42", "symbol or a space"),
        (too_long.as_str(), "1024"),
        ("gus gus gus gus gus", "username"),
        ("aethertap aethertap aethertap", "aethertap"),
        ("aaaaaaaaaaaa!", "easy to guess"),
    ] {
        let res = instance
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/auth/password",
                    &format!(r#"{{"new":"{candidate}"}}"#),
                ),
                &cookie,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{candidate}");
        assert!(
            text(res).await.contains(words),
            "{candidate} says nothing about {words}"
        );
    }
    // And takes a strong one.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                r#"{"new":"woven slate violets! 42"}"#,
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn usernames_are_one_name_whatever_their_case() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let post = |name: &str| {
        with_cookie(
            write(
                Method::POST,
                "/api/users",
                &format!(r#"{{"username":"{name}"}}"#),
            ),
            &admin,
        )
    };
    assert_eq!(instance.send(post("Dana")).await.status(), StatusCode::OK);
    // Any case of a taken name is taken.
    let twice = instance.send(post("dANA")).await;
    assert_eq!(twice.status(), StatusCode::BAD_REQUEST);
    assert!(text(twice).await.contains("taken"));
    // A name is stored trimmed: the spaces of a taken name do not free it.
    assert_eq!(
        instance.send(post(" Dana ")).await.status(),
        StatusCode::BAD_REQUEST
    );
    for bad in ["", " ", "a b", "da#na", &"x".repeat(33)] {
        assert_eq!(
            instance.send(post(bad)).await.status(),
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }
    // Letters, digits, '.', '_' and '-' are good.
    assert_eq!(
        instance.send(post("ok_name-1.x")).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_admin_lists_users_and_me_names_them() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (id, _) = instance.create_user(&admin, "quinn").await;
    let list = text(instance.send(get("/api/users", Some(&admin))).await).await;
    let users: serde_json::Value = serde_json::from_str(&list).unwrap();
    assert_eq!(users[0]["username"], "admin");
    assert_eq!(users[0]["is_admin"], true);
    assert_eq!(users[0]["role_id"], 1);
    assert_eq!(users[1]["id"], id);
    assert_eq!(users[1]["username"], "quinn");
    assert_eq!(users[1]["is_admin"], false);
    assert_eq!(users[1]["role_id"], 2, "a new user without a role is User");
    assert_eq!(users[1]["must_change_password"], true);
    assert!(users[1]["created_at"].is_i64(), "{list}");
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["is_admin"], true);
    // Signed out: no name, no admin.
    let out: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", None)).await).await).unwrap();
    assert_eq!(out["username"], serde_json::Value::Null);
    assert_eq!(out["is_admin"], false);
}

#[tokio::test]
async fn deleting_a_user_takes_their_rows_and_sessions() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let keep = instance.new_deck(&admin, "Keep").await;
    let (id, otp) = instance.create_user(&admin, "liam").await;
    let otp_cookie = instance.sign_in_as("liam", &otp).await;
    // Set liam's real password first; a one-time session may not make decks.
    let set = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}"}}"#, common::password()),
            ),
            &otp_cookie,
        ))
        .await;
    assert_eq!(set.status(), StatusCode::OK);
    let liam = cookie_of(&set);
    let theirs = instance.new_deck(&liam, "Theirs").await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/prints",
                &format!(r#"{{"deck_id":{theirs}}}"#),
            ),
            &liam,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // The admin cannot delete themself.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, "/api/users/1", ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    let gone = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/users/{id}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(gone.status(), StatusCode::NO_CONTENT);
    // Their sessions stop working and their rows are gone.
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&liam)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let decks: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM decks WHERE user_id = ?"#,
        id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    let prints: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM prints WHERE user_id = ?"#,
        id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!((decks, prints), (0, 0));
    // The owner's data is untouched, and there is no user to delete twice.
    assert_eq!(
        instance
            .send(get(&format!("/api/decks/{keep}"), Some(&admin)))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, &format!("/api/users/{id}"), ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_reset_drops_only_that_users_sessions() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (id, otp) = instance.create_user(&admin, "noor").await;
    let a = instance.sign_in_as("noor", &otp).await;
    let b = instance.sign_in_as("noor", &otp).await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/users/{id}/reset"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["id"].as_i64(), Some(id));
    assert_eq!(body["username"].as_str(), Some("noor"));
    let fresh_otp = body["one_time_password"].as_str().unwrap().to_owned();
    for c in [a, b] {
        assert_eq!(
            instance.send(get("/api/settings", Some(&c))).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    // The new one-time password signs in; the admin's session was untouched.
    let back = instance.sign_in_as("noor", &fresh_otp).await;
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&back)))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&admin)))
            .await
            .status(),
        StatusCode::OK
    );
    // The admin cannot reset themself, and there is no unknown id.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, "/api/users/1/reset", "{}"),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, "/api/users/999/reset", "{}"),
                &admin
            ))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn roles_start_as_admin_and_user_and_only_the_admin_touches_them() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let res = instance.send(get("/api/roles", Some(&admin))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let roles: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(
        roles,
        serde_json::json!([
            {"id": 1, "name": "Admin"},
            {"id": 2, "name": "User"},
        ])
    );
    // A regular user is refused on every role route, and asked nothing.
    let member = instance.member(&admin, "gus", &common::password()).await;
    let cases: Vec<(Method, String, String)> = vec![
        (Method::GET, "/api/roles".to_owned(), String::new()),
        (
            Method::POST,
            "/api/roles".to_owned(),
            r#"{"name":"Friend"}"#.to_owned(),
        ),
        (
            Method::PUT,
            "/api/roles/2".to_owned(),
            r#"{"name":"Folks"}"#.to_owned(),
        ),
        (Method::DELETE, "/api/roles/2".to_owned(), String::new()),
    ];
    for (method, path, body) in cases {
        let req = with_cookie(write(method.clone(), &path, &body), &member);
        let res = instance.send(req).await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{method} {path}");
        assert!(
            text(res).await.contains("Only the admin can change this"),
            "{method} {path}"
        );
    }
}

#[tokio::test]
async fn the_built_in_roles_stay_whole_and_custom_names_are_checked() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let put = |id: i64, body: &str| {
        with_cookie(
            write(Method::PUT, &format!("/api/roles/{id}"), body),
            &admin,
        )
    };
    let del = |id: i64| {
        with_cookie(
            write(Method::DELETE, &format!("/api/roles/{id}"), ""),
            &admin,
        )
    };
    // The Admin role keeps its name: an admin can always do everything.
    let res = instance.send(put(1, r#"{"name":"Root"}"#)).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert_eq!(instance.send(del(1)).await.status(), StatusCode::FORBIDDEN);
    // The User role keeps its name. Any spelling other than the exact name is a rename,
    // the right case included.
    for name in [r#""Folks""#, r#""user""#, r#""USER""#] {
        let res = instance
            .send(put(2, &format!(r#"{{"name":{name}}}"#)))
            .await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{name}");
        assert!(
            text(res).await.contains("renamed"),
            "{name} says nothing about renaming"
        );
    }
    assert_eq!(instance.send(del(2)).await.status(), StatusCode::FORBIDDEN);
    // An unknown role is refused, and a body without a name never reaches the route.
    assert_eq!(
        instance.send(put(99, r#"{"name":"Ghost"}"#)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        instance.send(put(2, "{}")).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    // A custom role: made, renamed, and its name checked.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/roles", r#"{"name":" Friend "}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let made: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(made["name"], "Friend", "the name is stored trimmed");
    let id = made["id"].as_i64().unwrap();
    assert_eq!(
        instance.send(put(id, r#"{"name":"Pal"}"#)).await.status(),
        StatusCode::OK
    );
    // Names are one name whatever their case, the built-ins included.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, "/api/roles", r#"{"name":"pal"}"#),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, "/api/roles", r#"{"name":"admin"}"#),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance.send(put(1, r#"{"name":"Friend"}"#)).await.status(),
        StatusCode::FORBIDDEN
    );
    for name in [r#""""#, r#""  ""#, &format!(r#""{}""#, "x".repeat(33))] {
        assert_eq!(
            instance
                .send(with_cookie(
                    write(Method::POST, "/api/roles", &format!(r#"{{"name":{name}}}"#)),
                    &admin
                ))
                .await
                .status(),
            StatusCode::BAD_REQUEST,
            "{name}"
        );
    }
}

#[tokio::test]
async fn roles_travel_with_the_user_and_a_deleted_roles_users_become_user() {
    /// The role id the users list shows for this user.
    async fn role_of(instance: &Instance, admin: &str, id: i64) -> i64 {
        let list = text(instance.send(get("/api/users", Some(admin))).await).await;
        let users: serde_json::Value = serde_json::from_str(&list).unwrap();
        users
            .as_array()
            .unwrap()
            .iter()
            .find(|u| u["id"] == id)
            .unwrap()["role_id"]
            .as_i64()
            .unwrap()
    }
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let friend = instance.create_role(&admin, "Friend").await;
    // A user joins a chosen role; an unknown one is refused.
    let (id, _) = instance.create_user_role(&admin, "eli", friend).await;
    assert_eq!(role_of(&instance, &admin, id).await, friend);
    assert_eq!(
        instance
            .send(with_cookie(
                write(
                    Method::POST,
                    "/api/users",
                    r#"{"username":"zed","role_id":99}"#,
                ),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    // The admin moves a user between roles; unknown user and unknown role are refused.
    let set = |body: &str, id: i64| {
        with_cookie(
            write(Method::PUT, &format!("/api/users/{id}/role"), body),
            &admin,
        )
    };
    assert_eq!(
        instance.send(set(r#"{"role_id":1}"#, id)).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        instance.send(set(r#"{"role_id":99}"#, id)).await.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance.send(set(r#"{"role_id":2}"#, 999)).await.status(),
        StatusCode::NOT_FOUND
    );
    // Deleting a custom role moves its users to User; the built-ins stay.
    let mia = instance.create_role(&admin, "Mia-only").await;
    let (mia_user, _) = instance.create_user_role(&admin, "ana", mia).await;
    assert_eq!(role_of(&instance, &admin, mia_user).await, mia);
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, &format!("/api/roles/{mia}"), ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        role_of(&instance, &admin, mia_user).await,
        2,
        "the deleted role's users become User"
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::DELETE, "/api/roles/999", ""),
                &admin
            ))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_role_change_answers_on_the_next_request_of_a_live_session() {
    /// What /api/auth/me answers for this session.
    async fn me_of(instance: &Instance, cookie: &str) -> serde_json::Value {
        let res = instance.send(get("/api/auth/me", Some(cookie))).await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()
    }
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let dana = instance.member(&admin, "dana", &common::password()).await;
    let me = me_of(&instance, &dana).await;
    assert_eq!(me["is_admin"].as_bool(), Some(false));
    // The admin's own session stays; Dana's reads the new role on its next request, no
    // sign in again.
    let move_role = |role_id: i64| {
        with_cookie(
            write(
                Method::PUT,
                "/api/users/2/role",
                &format!(r#"{{"role_id":{role_id}}}"#),
            ),
            &admin,
        )
    };
    assert_eq!(
        instance.send(move_role(1)).await.status(),
        StatusCode::NO_CONTENT
    );
    let me = me_of(&instance, &dana).await;
    assert_eq!(
        me["is_admin"].as_bool(),
        Some(true),
        "the live session reads the new role"
    );
    assert_eq!(
        instance.send(get("/api/users", Some(&dana))).await.status(),
        StatusCode::OK,
        "a second admin lists the users without signing in again"
    );
    // And back to User, the powers go with the next request on.
    assert_eq!(
        instance.send(move_role(2)).await.status(),
        StatusCode::NO_CONTENT
    );
    let me = me_of(&instance, &dana).await;
    assert_eq!(me["is_admin"].as_bool(), Some(false));
    assert_eq!(
        instance.send(get("/api/users", Some(&dana))).await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn a_second_admin_has_every_admin_power_but_not_over_the_first() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let max = instance
        .member_role(&admin, "max", &common::password(), 1)
        .await;
    let max_id = user_id(&instance, &admin, "max").await;
    assert!(max_id > 1, "max is not the first account");
    // Every admin power: users, settings and roles are open to them.
    for (method, path, body) in [
        (Method::GET, "/api/users", ""),
        (Method::GET, "/api/roles", ""),
        (Method::POST, "/api/roles", r#"{"name":"Maxs friend"}"#),
    ] {
        let res = instance
            .send(with_cookie(write(method.clone(), path, body), &max))
            .await;
        assert_eq!(res.status(), StatusCode::OK, "{method} {path}");
    }
    // The first account is untouchable for them: no role change, no reset, no delete.
    for (method, path) in [
        (Method::POST, "/api/users/1/reset"),
        (Method::DELETE, "/api/users/1"),
    ] {
        let res = instance
            .send(with_cookie(
                write(method.clone(), path, r#"{"role_id":2}"#),
                &max,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{method} {path}");
        assert!(text(res).await.contains("first account"), "{method} {path}");
    }
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/users/1/role", r#"{"role_id":2}"#),
            &max,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    // The first admin is never unmade: their own route cannot change their role either.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::PUT, "/api/users/1/role", r#"{"role_id":2}"#),
                &admin
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    // Max cannot change their own account through the Users routes.
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, &format!("/api/users/{max_id}/reset"), "{}"),
                &max
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance
            .send(with_cookie(
                write(
                    Method::PUT,
                    &format!("/api/users/{max_id}/role"),
                    r#"{"role_id":2}"#
                ),
                &max
            ))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn a_second_admin_resets_regular_users_and_reset_account_keeps_the_first_admin() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let max = instance
        .member_role(&admin, "max", &common::password(), 1)
        .await;
    let (_, otp) = instance.create_user(&admin, "gus").await;
    let gus_cookie = instance.sign_in_as("gus", &otp).await;
    let gus_id = user_id(&instance, &admin, "gus").await;
    assert_eq!(
        instance
            .send(with_cookie(
                write(Method::POST, &format!("/api/users/{gus_id}/reset"), "{}"),
                &max
            ))
            .await
            .status(),
        StatusCode::OK
    );
    // The reset took: the one-time session of gus died with the older password.
    assert_eq!(
        instance
            .send(get("/api/settings", Some(&gus_cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    // And aethertap reset-account keeps making user 1 the Admin: the reset write claims role 1.
    aethertap::auth::reset(&instance.state.db, &instance.state.auth)
        .await
        .unwrap();
    let role: i64 =
        sqlx::query_scalar!(r#"SELECT role_id AS "role_id!: i64" FROM users WHERE id = 1"#)
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    assert_eq!(role, 1);
}

/// Adds the `Origin` header the passkey routes read their relying party from.
fn with_origin(mut req: Request<Body>, origin: &str) -> Request<Body> {
    req.headers_mut().insert("origin", origin.parse().unwrap());
    req
}

/// Turns two factor on for the cookie's user, and returns their base32 secret.
async fn enable_totp(instance: &Instance, cookie: &str, password: &str) -> String {
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/start",
                &format!(r#"{{"password":"{password}"}}"#),
            ),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    let secret = body["secret"].as_str().unwrap().to_owned();
    let code = aethertap::totp::current_code(&secret, aethertap::time::now()).unwrap();
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/confirm",
                &format!(r#"{{"code":"{code}"}}"#),
            ),
            cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    secret
}

/// A valid code for the step after the current one, so it has not been spent by confirming.
fn next_code(secret: &str) -> String {
    aethertap::totp::current_code(secret, aethertap::time::now() + 30).unwrap()
}

#[tokio::test]
async fn totp_start_needs_the_right_password() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let wrong = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/start",
                &format!(r#"{{"password":"{}"}}"#, common::password()),
            ),
            &admin,
        ))
        .await;
    assert_eq!(wrong.status(), StatusCode::FORBIDDEN);
    let good = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/start",
                &format!(r#"{{"password":"{}"}}"#, instance.password),
            ),
            &admin,
        ))
        .await;
    assert_eq!(good.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(good).await).unwrap();
    // A 20 byte secret is 32 base32 characters.
    assert_eq!(body["secret"].as_str().unwrap().len(), 32);
    assert!(
        body["uri"]
            .as_str()
            .unwrap()
            .starts_with("otpauth://totp/Aethertap:admin?secret=")
    );
    assert!(body["qr_svg"].as_str().unwrap().contains("<svg"));
}

#[tokio::test]
async fn a_pending_secret_does_not_affect_sign_in_until_confirmed() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let started = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/start",
                &format!(r#"{{"password":"{}"}}"#, instance.password),
            ),
            &admin,
        ))
        .await;
    assert_eq!(started.status(), StatusCode::OK);
    // A pending secret is not two factor yet: a plain sign in still works, no code asked.
    let body = format!(
        r#"{{"username":"admin","password":"{}"}}"#,
        instance.password
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["signed_in"], true);
    assert_eq!(me["needs_code"], false);
}

#[tokio::test]
async fn sign_in_needs_the_two_factor_code() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let secret = enable_totp(&instance, &admin, &instance.password).await;
    // The password alone asks for a code and starts no session.
    let body = format!(
        r#"{{"username":"admin","password":"{}"}}"#,
        instance.password
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get(header::SET_COOKIE).is_none());
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["signed_in"], false);
    assert_eq!(me["needs_code"], true);
    // A wrong code is named: the password was already known to be right.
    let good = next_code(&secret);
    let wrong = format!(
        "{{\"username\":\"admin\",\"password\":\"{}\",\"code\":\"{}\"}}",
        instance.password,
        good.chars()
            .enumerate()
            .map(|(n, c)| if n == 5 {
                if c == '0' { '1' } else { '0' }
            } else {
                c
            })
            .collect::<String>()
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &wrong))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    assert!(res.headers().get(header::SET_COOKIE).is_none());
    assert_eq!(text(res).await, r#"{"error":"Wrong code"}"#);
    // The right code signs in and starts a session.
    let right = format!(
        r#"{{"username":"admin","password":"{}","code":"{good}"}}"#,
        instance.password
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &right))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get(header::SET_COOKIE).is_some());
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["signed_in"], true);
    assert_eq!(me["needs_code"], false);
}

#[tokio::test]
async fn a_two_factor_code_counts_once_when_sent_at_once() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let secret = enable_totp(&instance, &admin, &instance.password).await;
    let code = next_code(&secret);
    let body = format!(
        r#"{{"username":"admin","password":"{}","code":"{code}"}}"#,
        instance.password
    );
    let (a, b) = tokio::join!(
        instance.send(write(Method::POST, "/api/auth/sign-in", &body)),
        instance.send(write(Method::POST, "/api/auth/sign-in", &body)),
    );
    let statuses = [a.status(), b.status()];
    assert_eq!(
        statuses.iter().filter(|s| **s == StatusCode::OK).count(),
        1,
        "one sign in should spend the code: {statuses:?}"
    );
    assert_eq!(
        statuses
            .iter()
            .filter(|s| **s == StatusCode::UNAUTHORIZED)
            .count(),
        1,
        "the other should read as the wrong password: {statuses:?}"
    );
}

#[tokio::test]
async fn totp_disable_needs_the_password() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let _ = enable_totp(&instance, &admin, &instance.password).await;
    let wrong = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/disable",
                &format!(r#"{{"password":"{}"}}"#, common::password()),
            ),
            &admin,
        ))
        .await;
    assert_eq!(wrong.status(), StatusCode::FORBIDDEN);
    let off = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/totp/disable",
                &format!(r#"{{"password":"{}"}}"#, instance.password),
            ),
            &admin,
        ))
        .await;
    assert_eq!(off.status(), StatusCode::NO_CONTENT);
    let (secret, pending, last) =
        sqlx::query_as::<_, (Option<String>, Option<String>, Option<i64>)>(
            "SELECT totp_secret, totp_pending, totp_last_step FROM users WHERE id = 1",
        )
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!((secret, pending, last), (None, None, None));
    // Two factor is off, so the password alone signs in again.
    let body = format!(
        r#"{{"username":"admin","password":"{}"}}"#,
        instance.password
    );
    assert_eq!(
        instance
            .send(write(Method::POST, "/api/auth/sign-in", &body))
            .await
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn reset_clears_two_factor() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (id, otp) = instance.create_user(&admin, "noor").await;
    let otp_cookie = instance.sign_in_as("noor", &otp).await;
    let noor_password = common::password();
    let set = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{noor_password}"}}"#),
            ),
            &otp_cookie,
        ))
        .await;
    let noor = cookie_of(&set);
    let _ = enable_totp(&instance, &noor, &noor_password).await;
    let on: bool = sqlx::query_scalar("SELECT totp_secret IS NOT NULL FROM users WHERE id = ?")
        .bind(id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert!(on, "two factor should be on before the reset");
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/users/{id}/reset"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let (secret, pending, last) =
        sqlx::query_as::<_, (Option<String>, Option<String>, Option<i64>)>(
            "SELECT totp_secret, totp_pending, totp_last_step FROM users WHERE id = ?",
        )
        .bind(id)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!((secret, pending, last), (None, None, None));
}

#[tokio::test]
async fn passkey_start_needs_the_password_and_asks_for_a_resident_key() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let wrong = instance
        .send(with_cookie(
            with_origin(
                write(
                    Method::POST,
                    "/api/auth/passkeys/start",
                    &format!(r#"{{"password":"{}","name":"key"}}"#, common::password()),
                ),
                "https://aethertap.example",
            ),
            &admin,
        ))
        .await;
    assert_eq!(wrong.status(), StatusCode::FORBIDDEN);
    let good = instance
        .send(with_cookie(
            with_origin(
                write(
                    Method::POST,
                    "/api/auth/passkeys/start",
                    &format!(r#"{{"password":"{}","name":"key"}}"#, instance.password),
                ),
                "https://aethertap.example",
            ),
            &admin,
        ))
        .await;
    assert_eq!(good.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(good).await).unwrap();
    assert!(body["ceremony"].is_string());
    let selection = &body["options"]["authenticatorSelection"];
    assert_eq!(selection["residentKey"], "required");
    assert_eq!(selection["requireResidentKey"], true);
    assert_eq!(selection["userVerification"], "required");
    // A name over 64 characters is refused before anything else.
    let long_name = "x".repeat(65);
    let bad = instance
        .send(with_cookie(
            with_origin(
                write(
                    Method::POST,
                    "/api/auth/passkeys/start",
                    &format!(
                        r#"{{"password":"{}","name":"{long_name}"}}"#,
                        instance.password
                    ),
                ),
                "https://aethertap.example",
            ),
            &admin,
        ))
        .await;
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn passkey_routes_without_an_origin_are_refused() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let no_origin = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/passkeys/start",
                &format!(r#"{{"password":"{}","name":"key"}}"#, instance.password),
            ),
            &admin,
        ))
        .await;
    assert_eq!(no_origin.status(), StatusCode::BAD_REQUEST);
    // The open sign-in start still needs an Origin to name the relying party.
    let open_no_origin = instance
        .send(write(Method::POST, "/api/auth/passkey/sign-in/start", "{}"))
        .await;
    assert_eq!(open_no_origin.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_passkey_relying_party_comes_from_the_origin_not_the_host() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let mut req = write(
        Method::POST,
        "/api/auth/passkeys/start",
        &format!(r#"{{"password":"{}","name":"key"}}"#, instance.password),
    );
    req.headers_mut()
        .insert(header::HOST, "wrong.example".parse().unwrap());
    let res = instance
        .send(with_cookie(
            with_origin(req, "https://aethertap.example"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["options"]["rp"]["id"], "aethertap.example");
}

#[tokio::test]
async fn passkey_sign_in_finish_is_refused_and_counted() {
    let instance = Instance::new(false).await;
    let attempt = || {
        with_origin(
            write(
                Method::POST,
                "/api/auth/passkey/sign-in/finish",
                r#"{"ceremony":"no-such-ceremony","credential":{}}"#,
            ),
            "https://aethertap.example",
        )
    };
    assert_eq!(
        instance.send(attempt()).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let mut blocked = false;
    for _ in 0..10 {
        if instance.send(attempt()).await.status() == StatusCode::TOO_MANY_REQUESTS {
            blocked = true;
            break;
        }
    }
    assert!(
        blocked,
        "passkey sign-in attempts were not counted by the throttle"
    );
}

#[tokio::test]
async fn every_passkey_sign_in_failure_says_the_same_one_thing() {
    let instance = Instance::new(false).await;
    // A ceremony of its own, so each refusal below is the one the attempt itself earns.
    let start = instance
        .send(with_origin(
            write(Method::POST, "/api/auth/passkey/sign-in/start", "{}"),
            "https://aethertap.example",
        ))
        .await;
    assert_eq!(start.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(start).await).unwrap();
    let ceremony = body["ceremony"].as_str().unwrap().to_owned();
    // An unknown ceremony, a credential that is not one, and one that parses but names no
    // user of this server: every failure says the one refusal, never "Not signed in".
    for credential in [
        serde_json::json!({"ceremony": "no-such-ceremony", "credential": {}}),
        serde_json::json!({"ceremony": ceremony, "credential": {}}),
        serde_json::json!({"ceremony": ceremony, "credential": {"type": "public-key", "id": "no-such-key", "rawId": "no-such-key", "response": {"authenticatorData": "no-such", "clientExtensionResults": {}, "signature": "no-such", "userHandle": "no-such"}}}),
    ] {
        let res = instance
            .send(with_origin(
                write(
                    Method::POST,
                    "/api/auth/passkey/sign-in/finish",
                    &credential.to_string(),
                ),
                "https://aethertap.example",
            ))
            .await;
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{credential}");
        assert_eq!(
            text(res).await,
            r#"{"error":"That passkey does not work here"}"#,
            "{credential}"
        );
    }
}

#[tokio::test]
async fn only_your_own_passkey_can_be_removed() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (_, otp) = instance.create_user(&admin, "liam").await;
    let otp_cookie = instance.sign_in_as("liam", &otp).await;
    let liam_password = common::password();
    let set = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{liam_password}"}}"#),
            ),
            &otp_cookie,
        ))
        .await;
    let liam = cookie_of(&set);
    let liam_id: i64 =
        sqlx::query_scalar!(r#"SELECT id AS "id!" FROM users WHERE username = 'liam'"#)
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    // A passkey row for liam, added directly (no real authenticator is available here).
    let passkey_id: i64 = sqlx::query_scalar!(
        r#"INSERT INTO passkeys (user_id, name, rp_id, credential, created_at, last_used_at)
           VALUES (?, 'key', 'aethertap.example', '{}', 1, NULL) RETURNING id AS "id!""#,
        liam_id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    // The admin cannot remove it: it is as if it did not exist for them.
    let not_theirs = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/auth/passkeys/{passkey_id}"),
                &format!(r#"{{"password":"{}"}}"#, instance.password),
            ),
            &admin,
        ))
        .await;
    assert_eq!(not_theirs.status(), StatusCode::NOT_FOUND);
    // Liam removes their own.
    let removed = instance
        .send(with_cookie(
            write(
                Method::DELETE,
                &format!("/api/auth/passkeys/{passkey_id}"),
                &format!(r#"{{"password":"{liam_password}"}}"#),
            ),
            &liam,
        ))
        .await;
    assert_eq!(removed.status(), StatusCode::NO_CONTENT);
    let left: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM passkeys WHERE id = ?"#,
        passkey_id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn reset_and_delete_remove_passkeys() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (id, _) = instance.create_user(&admin, "noor").await;
    for name in ["a", "b"] {
        sqlx::query!(
            "INSERT INTO passkeys (user_id, name, rp_id, credential, created_at, last_used_at) VALUES (?, ?, 'aethertap.example', '{}', 1, NULL)",
            id,
            name
        )
        .execute(&instance.state.db)
        .await
        .unwrap();
    }
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/users/{id}/reset"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let left: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM passkeys WHERE user_id = ?"#,
        id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(left, 0, "a reset drops the user's passkeys");
    // Deleting a user removes theirs by the foreign key's cascade.
    let (id2, _) = instance.create_user(&admin, "sam").await;
    sqlx::query!(
        "INSERT INTO passkeys (user_id, name, rp_id, credential, created_at, last_used_at) VALUES (?, 'a', 'aethertap.example', '{}', 1, NULL)",
        id2
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    let gone = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/users/{id2}"), ""),
            &admin,
        ))
        .await;
    assert_eq!(gone.status(), StatusCode::NO_CONTENT);
    let left: i64 = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM passkeys WHERE user_id = ?"#,
        id2
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(left, 0, "deleting a user cascades to their passkeys");
}

#[tokio::test]
async fn the_new_private_routes_refuse_and_only_the_expected_routes_are_open() {
    let instance = Instance::new(false).await;
    for (method, path) in [
        (Method::GET, "/api/auth/methods"),
        (Method::POST, "/api/auth/totp/start"),
        (Method::POST, "/api/auth/totp/confirm"),
        (Method::POST, "/api/auth/totp/disable"),
        (Method::POST, "/api/auth/passkeys/start"),
        (Method::POST, "/api/auth/passkeys/finish"),
        (Method::DELETE, "/api/auth/passkeys/1"),
        (Method::GET, "/api/devices"),
        (Method::DELETE, "/api/devices/1"),
    ] {
        assert_eq!(
            instance
                .send(write(method.clone(), path, "{}"))
                .await
                .status(),
            StatusCode::UNAUTHORIZED,
            "{method} {path} answered without a session"
        );
    }
    // The passkey sign-in routes are open: they answer something other
    // than 401 with no session.
    for path in [
        "/api/auth/passkey/sign-in/start",
        "/api/auth/passkey/sign-in/finish",
    ] {
        assert_ne!(
            instance
                .send(write(Method::POST, path, "{}"))
                .await
                .status(),
            StatusCode::UNAUTHORIZED,
            "{path} is open"
        );
    }
    // Only those were added to the open list.
    let base = [
        "/api/health",
        "/api/auth/me",
        "/api/auth/sign-in",
        "/api/auth/sign-out",
    ];
    let added: Vec<&str> = http::OPEN
        .iter()
        .filter(|(_, path)| !base.contains(path))
        .map(|(_, path)| *path)
        .collect();
    assert_eq!(
        added,
        vec![
            "/api/auth/passkey/sign-in/start",
            "/api/auth/passkey/sign-in/finish",
        ]
    );
}

#[tokio::test]
async fn another_user_cannot_finish_a_registration_they_did_not_start() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // A second user with a real password, so they can reach the passkey routes at all.
    let (_, otp) = instance.create_user(&admin, "liam").await;
    let otp_cookie = instance.sign_in_as("liam", &otp).await;
    let set = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}"}}"#, common::password()),
            ),
            &otp_cookie,
        ))
        .await;
    let liam = cookie_of(&set);

    // The admin starts a registration and holds its ceremony id.
    let started = instance
        .send(with_cookie(
            with_origin(
                write(
                    Method::POST,
                    "/api/auth/passkeys/start",
                    &format!(r#"{{"password":"{}","name":"key"}}"#, instance.password),
                ),
                "https://aethertap.example",
            ),
            &admin,
        ))
        .await;
    assert_eq!(started.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(started).await).unwrap();
    let ceremony = body["ceremony"].as_str().unwrap().to_owned();
    // A credential of the shape the browser sends, but one no authenticator made: the refusal
    // below is about whose ceremony it is, not about the credential's shape.
    let finish_body = serde_json::json!({
        "ceremony": ceremony,
        "credential": {
            "type": "public-key",
            "id": "no-such-key",
            "rawId": "AQID",
            "response": {
                "attestationObject": "AQID",
                "clientDataJSON": "AQID"
            }
        }
    })
    .to_string();

    // Liam finishing the admin's ceremony is refused and reads as gone.
    let stolen = instance
        .send(with_cookie(
            with_origin(
                write(Method::POST, "/api/auth/passkeys/finish", &finish_body),
                "https://aethertap.example",
            ),
            &liam,
        ))
        .await;
    assert_eq!(stolen.status(), StatusCode::BAD_REQUEST);
    let body: serde_json::Value = serde_json::from_str(&text(stolen).await).unwrap();
    assert_eq!(body["error"].as_str().unwrap(), "That registration is gone");

    // The admin's ceremony was not consumed by Liam: the admin still clears the ownership check and
    // fails only on the bogus credential, so the ceremony was still there.
    let mine = instance
        .send(with_cookie(
            with_origin(
                write(Method::POST, "/api/auth/passkeys/finish", &finish_body),
                "https://aethertap.example",
            ),
            &admin,
        ))
        .await;
    assert_eq!(mine.status(), StatusCode::BAD_REQUEST);
    let body: serde_json::Value = serde_json::from_str(&text(mine).await).unwrap();
    assert_ne!(
        body["error"].as_str().unwrap(),
        "That registration is gone",
        "the admin's own ceremony should still be present after Liam's refusal"
    );
}

#[tokio::test]
async fn claiming_a_new_instance_names_the_admin() {
    let instance = Instance::new(true).await;
    let cookie = instance.sign_in().await;
    // A bad name saves nothing and says so.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"a b"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    // A taken name, any case, saves nothing and says so.
    sqlx::query(
        "INSERT INTO users (username, password_hash, must_change, role_id, created_at)
         VALUES ('zed', 'not a hash', 0, 2, 1)",
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"ZED"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(text(res).await.contains("taken"));
    // The password rules judge against the name chosen, not the one the session came with.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                r#"{"new":"wizard wizard wizard!","username":"wizard"}"#,
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(text(res).await.contains("username"));
    // No refusal saved anything.
    let row: (String, bool) = sqlx::query_as(
        r#"SELECT username, must_change AS "must_change!: bool" FROM users WHERE id = 1"#,
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(row.0, "admin");
    assert!(row.1);
    // The claim with a name and a password saves them together.
    let chosen = common::password();
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{chosen}","username":"wizard"}}"#),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "wizard");
    assert_eq!(me["must_change_password"], false);
    assert_eq!(me["must_choose_name"], false);
    // The old name no longer opens the instance and the new one does.
    assert_eq!(
        instance
            .send(write(
                Method::POST,
                "/api/auth/sign-in",
                &format!(r#"{{"username":"admin","password":"{chosen}"}}"#)
            ))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    instance.sign_in_as("wizard", &chosen).await;
}

#[tokio::test]
async fn an_ordinary_user_cannot_name_itself_while_claiming() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // A new user with a one-time password sends a name with their first password: the name is
    // ignored, not validated, not judged against, and the account keeps the one it was made with.
    let (gus_id, otp) = instance.create_user(&admin, "gus").await;
    let cookie = instance.sign_in_as("gus", &otp).await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"gustavo"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "gus");
    // An invalid name is ignored too, not refused: it is not this account's to choose.
    let (ivy_id, otp) = instance.create_user(&admin, "ivy").await;
    let cookie = instance.sign_in_as("ivy", &otp).await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"a b"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "ivy");
    // Neither claim confirmed a name for an account that was never asked.
    for id in [gus_id, ivy_id] {
        let confirmed: i64 = sqlx::query_scalar("SELECT name_confirmed FROM users WHERE id = ?")
            .bind(id)
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
        assert_eq!(
            confirmed, 0,
            "user {id} was never asked, so no claim confirms a name"
        );
    }
    // The same after an admin reset: the new one-time password claims name-less the same way.
    let res = instance
        .send(with_cookie(
            write(Method::POST, &format!("/api/users/{gus_id}/reset"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let issued: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    let otp = issued["one_time_password"].as_str().unwrap();
    let cookie = instance.sign_in_as("gus", otp).await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"hacker"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // The claim ended the one-time session and replaced it; the probe uses the new one.
    let fresh = cookie_of(&res);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "gus");
    // The strength probe honours a given name only in that same case: gus is judged against gus,
    // whatever the probe says.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                r#"{"candidate":"wizard wizard wizard!","username":"wizard"}"#,
            ),
            &fresh,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let said = text(res).await;
    assert!(!said.contains("username"), "{said}");
}

#[tokio::test]
async fn the_first_account_cannot_rename_itself_after_its_name_is_confirmed() {
    let instance = Instance::new(true).await;
    let cookie = instance.sign_in().await;
    // The claim names the first account and confirms its name.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"wizard"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // A reset-account makes the password one-time again, and keeps the confirmed name.
    aethertap::auth::reset(&instance.state.db, &instance.state.auth)
        .await
        .unwrap();
    // The reset printed a one-time password the test cannot read; a known one takes its place,
    // which is the state the sign in sees.
    let hash: PasswordHash = Argon2::default()
        .hash_password(instance.password.as_bytes())
        .unwrap();
    sqlx::query("UPDATE users SET password_hash = ? WHERE id = 1")
        .bind(hash.to_string())
        .execute(&instance.state.db)
        .await
        .unwrap();
    let cookie = instance.sign_in_as("wizard", &instance.password).await;
    // The claim carries a new name; the confirmed name does not move.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}","username":"hacker"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "wizard");
}

#[tokio::test]
async fn the_first_account_answers_for_its_name_once() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // The instance was claimed before this change: the question waits, and this sign in is it.
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["must_choose_name"], true);
    // A member is never asked, and the route refuses them.
    let gus = instance.member(&admin, "gus", &common::password()).await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"gus2"}"#),
            &gus,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    // A bad name refuses and keeps the question.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"a b"}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    // So does a taken one, any case.
    instance.create_user(&admin, "zed").await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"ZED"}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(text(res).await.contains("taken"));
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["must_choose_name"], true);
    // Picking another name answers it, and the session keeps working under the new name.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"wizard"}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "wizard");
    assert_eq!(me["must_choose_name"], false);
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(me["username"], "wizard");
    assert_eq!(me["must_choose_name"], false);
    // The question never returns, also not after a reset-account.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"again"}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    aethertap::auth::reset(&instance.state.db, &instance.state.auth)
        .await
        .unwrap();
    let row: (String, bool, bool) = sqlx::query_as(
        r#"SELECT username, must_change AS "must_change!: bool",
                  name_confirmed AS "name_confirmed!: bool"
           FROM users WHERE id = 1"#,
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(row.0, "wizard", "the reset keeps the chosen name");
    assert!(row.1, "the reset makes the password one-time again");
    assert!(row.2, "the answered question stays answered");
}

#[tokio::test]
async fn each_account_keeps_how_the_app_looks() {
    /// What /api/auth/me answers for this session.
    async fn me_of(instance: &Instance, cookie: &str) -> serde_json::Value {
        let res = instance.send(get("/api/auth/me", Some(cookie))).await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str::<serde_json::Value>(&text(res).await).unwrap()
    }
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // A new account starts on the device's own look.
    let dana_password = common::password();
    let dana = instance.member(&admin, "dana", &dana_password).await;
    assert_eq!(me_of(&instance, &dana).await["look"], "device");
    // Saving a look answers 204 with no body, and the saved look answers every Me of the
    // account: the live session and a fresh sign in.
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/auth/look", r#"{"look":"light"}"#),
            &dana,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(text(res).await, "");
    assert_eq!(me_of(&instance, &dana).await["look"], "light");
    let res = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(r#"{{"username":"dana","password":"{dana_password}"}}"#),
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["look"], "light");
    // Another account keeps its own look.
    assert_eq!(me_of(&instance, &admin).await["look"], "device");
    // A word that is not one of the three is refused, and nothing is saved.
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/auth/look", r#"{"look":"neon"}"#),
            &dana,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(me_of(&instance, &dana).await["look"], "light");
    // Without a session the route is refused.
    let res = instance
        .send(write(Method::PUT, "/api/auth/look", r#"{"look":"dark"}"#))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    // Signed out, the Me says no look.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/sign-out", ""),
            &dana,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", None)).await).await).unwrap();
    assert_eq!(me["look"], serde_json::Value::Null);
}

#[tokio::test]
async fn the_admin_renames_a_user_and_nothing_else_moves() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let gus_password = common::password();
    let gus_cookie = instance.member(&admin, "gus", &gus_password).await;
    let gus_id = user_id(&instance, &admin, "gus").await;
    let max_cookie = instance
        .member_role(&admin, "max", &common::password(), 1)
        .await;
    let max_id = user_id(&instance, &admin, "max").await;
    let rename = |cookie: &str, id: i64, name: &str| {
        with_cookie(
            write(
                Method::PUT,
                &format!("/api/users/{id}/name"),
                &format!(r#"{{"username":"{name}"}}"#),
            ),
            cookie,
        )
    };
    // The same targets as a role change: not the first account, not your own account.
    assert_eq!(
        instance
            .send(rename(&max_cookie, 1, "wizard"))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        instance
            .send(rename(&max_cookie, max_id, "other"))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    // A member cannot rename at all, and a name that is taken in any case is refused.
    assert_eq!(
        instance
            .send(rename(&gus_cookie, max_id, "x"))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        instance
            .send(rename(&admin, gus_id, "Admin"))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        instance.send(rename(&admin, gus_id, "a b")).await.status(),
        StatusCode::BAD_REQUEST
    );
    // The rename itself: only the sign-in name changes.
    assert_eq!(
        instance
            .send(rename(&admin, gus_id, "gustavo"))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/users", Some(&admin))).await).await)
            .unwrap();
    assert!(
        list.as_array()
            .is_some_and(|u| u.iter().any(|u| u["username"] == "gustavo")),
        "{list}"
    );
    // The session survives the rename and now names the new one.
    let me: serde_json::Value = serde_json::from_str(
        &text(instance.send(get("/api/auth/me", Some(&gus_cookie))).await).await,
    )
    .unwrap();
    assert_eq!(me["username"], "gustavo");
    // The same password opens the account under the new name, and not the old one.
    instance.sign_in_as("gustavo", &gus_password).await;
    assert_eq!(
        instance
            .send(write(
                Method::POST,
                "/api/auth/sign-in",
                &format!(r#"{{"username":"gus","password":"{gus_password}"}}"#)
            ))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    // The password route is not a rename route: a user past the claim keeps their name there.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(
                    r#"{{"current":"{}","new":"{}","username":"hacker"}}"#,
                    gus_password,
                    common::password()
                ),
            ),
            &gus_cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["username"], "gustavo");
}

#[tokio::test]
async fn reset_account_keeps_the_chosen_name_even_when_admin_is_taken() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // The first account picks another name through the one-time question.
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/name", r#"{"username":"wizard"}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // Another user may now hold the name a fresh install would make.
    instance.create_user(&admin, "admin").await;
    // The reset-account keeps the chosen name and does not fail on the taken one.
    aethertap::auth::reset(&instance.state.db, &instance.state.auth)
        .await
        .unwrap();
    let row: (String, bool, i64) = sqlx::query_as(
        r#"SELECT username, must_change AS "must_change!: bool", role_id AS "role_id!: i64"
           FROM users WHERE id = 1"#,
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    assert_eq!(row.0, "wizard");
    assert!(row.1);
    assert_eq!(row.2, 1, "the first account stays the Admin");
}

#[tokio::test]
async fn a_fresh_reset_still_makes_the_admin() {
    let instance = Instance::new(true).await;
    // A fresh install has no first account until the reset makes one.
    sqlx::query("DELETE FROM users WHERE id = 1")
        .execute(&instance.state.db)
        .await
        .unwrap();
    aethertap::auth::reset(&instance.state.db, &instance.state.auth)
        .await
        .unwrap();
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = 1")
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(username, "admin");
}

#[tokio::test]
async fn the_strength_probe_judges_against_the_name_being_chosen() {
    let instance = Instance::new(true).await;
    let cookie = instance.sign_in().await;
    let probe = |username: &str| {
        with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                &format!(r#"{{"candidate":"wizard wizard wizard!","username":"{username}"}}"#),
            ),
            &cookie,
        )
    };
    // With the name the password is built on, the probe says the name is in it.
    let res = instance.send(probe("wizard")).await;
    assert_eq!(res.status(), StatusCode::OK);
    let said = text(res).await;
    let verdict: serde_json::Value = serde_json::from_str(&said).unwrap();
    assert!(
        verdict["problems"]
            .as_array()
            .is_some_and(|p| !p.is_empty()),
        "{said}"
    );
    assert!(said.contains("username"), "{said}");
    // With the session's own name the same password is weak too, but no advice names it.
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password/strength",
                r#"{"candidate":"wizard wizard wizard!","username":null}"#,
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let said = text(res).await;
    assert!(!said.contains("username"), "{said}");
}

#[tokio::test]
async fn a_deck_takes_only_the_formats_the_app_knows() {
    async fn create(
        instance: &Instance,
        admin: &str,
        body: &str,
    ) -> (StatusCode, serde_json::Value) {
        let res = instance
            .send(with_cookie(write(Method::POST, "/api/decks", body), admin))
            .await;
        (
            res.status(),
            serde_json::from_str(&text(res).await).unwrap(),
        )
    }

    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;

    // Each known format is kept, and one made with no format holds none.
    for (body, held) in [
        (
            r#"{"name":"Fated","format":"commander"}"#,
            Some("commander"),
        ),
        (r#"{"name":"Fated","format":"standard"}"#, Some("standard")),
        (r#"{"name":"Fated"}"#, None),
    ] {
        let (status, deck) = create(&instance, &admin, body).await;
        assert_eq!(status, StatusCode::OK, "{deck}");
        match held {
            Some(f) => assert_eq!(
                deck["format"],
                serde_json::Value::String(f.to_owned()),
                "{deck}"
            ),
            None => assert!(deck["format"].is_null(), "{deck}"),
        }
    }

    // An unknown format is refused at create and nothing is written: the list still holds the
    // three decks above.
    let (status, deck) = create(&instance, &admin, r#"{"name":"Fated","format":"legacy"}"#).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        deck["error"],
        serde_json::Value::String("Unknown format".to_owned())
    );
    let decks: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/decks", Some(&admin))).await).await)
            .unwrap();
    let list = decks.as_array().unwrap();
    assert_eq!(list.len(), 3);

    // The same rule on update, and a refused update changes nothing.
    let id = list[0]["id"].as_i64().unwrap();
    let patch = |format: &str| {
        instance.send(with_cookie(
            write(
                Method::PATCH,
                &format!("/api/decks/{id}"),
                &format!(r#"{{"format":"{format}"}}"#),
            ),
            &admin,
        ))
    };
    assert_eq!(patch("commander").await.status(), StatusCode::OK);
    assert_eq!(patch("legacy").await.status(), StatusCode::BAD_REQUEST);
    let deck: serde_json::Value = serde_json::from_str(
        &text(
            instance
                .send(get(&format!("/api/decks/{id}"), Some(&admin)))
                .await,
        )
        .await,
    )
    .unwrap();
    assert_eq!(
        deck["format"],
        serde_json::Value::String("commander".to_owned())
    );
    // An empty string clears the format.
    assert_eq!(patch("").await.status(), StatusCode::OK);
    let deck: serde_json::Value = serde_json::from_str(
        &text(
            instance
                .send(get(&format!("/api/decks/{id}"), Some(&admin)))
                .await,
        )
        .await,
    )
    .unwrap();
    assert!(deck["format"].is_null());
}

// ---------------------------------------------------------------------------
// Phones and tablets: devices.
// ---------------------------------------------------------------------------

/// Signs in `username` under the device name `name`, as the Android app does, and returns the
/// session cookie.
async fn sign_in_with_device(
    instance: &Instance,
    username: &str,
    password: &str,
    name: &str,
) -> String {
    let body = format!(r#"{{"username":"{username}","password":"{password}","device":"{name}"}}"#);
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    cookie_of(&res)
}

/// How many device rows the database holds.
async fn device_count(instance: &Instance) -> i64 {
    sqlx::query_scalar!(r#"SELECT COUNT(*) AS "count!: i64" FROM devices"#)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_sign_in_with_a_device_name_lists_it_and_one_without_lists_none() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // The admin's own sign in named no device, so none is listed.
    let res = instance.send(get("/api/devices", Some(&admin))).await;
    let list: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // A sign in that names its device lists it, with its name and last use.
    sign_in_with_device(&instance, "admin", &instance.password, "Pixel 10").await;
    let res = instance.send(get("/api/devices", Some(&admin))).await;
    let list: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(
        list[0]["name"],
        serde_json::Value::String("Pixel 10".to_owned())
    );
    assert!(list[0]["last_used_at"].as_i64().unwrap() > 0);
}

#[tokio::test]
async fn with_two_factor_on_only_the_sign_in_with_the_code_writes_the_device() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let secret = enable_totp(&instance, &admin, &instance.password).await;
    // The first answer asks for a code and starts no session, so it writes no device.
    let body = format!(
        r#"{{"username":"admin","password":"{}","device":"Pixel 10"}}"#,
        instance.password
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["signed_in"], false);
    assert_eq!(me["needs_code"], true);
    assert_eq!(device_count(&instance).await, 0);
    // The sign in with the code writes one.
    let code = next_code(&secret);
    let res = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"admin","password":"{}","device":"Pixel 10","code":"{code}"}}"#,
                instance.password
            ),
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(device_count(&instance).await, 1);
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(
        list[0]["name"],
        serde_json::Value::String("Pixel 10".to_owned())
    );
}

#[tokio::test]
async fn a_refused_sign_in_and_a_name_of_only_spaces_write_no_device() {
    let instance = Instance::new(false).await;
    let _admin = instance.sign_in().await;
    // A wrong password is refused and writes nothing.
    let res = instance
        .send(write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"admin","password":"{}","device":"Pixel 10"}}"#,
                common::password()
            ),
        ))
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(device_count(&instance).await, 0);
    // A name of only spaces never refuses a sign in, but writes no row.
    sign_in_with_device(&instance, "admin", &instance.password, "   ").await;
    assert_eq!(device_count(&instance).await, 0);
}

#[tokio::test]
async fn a_long_device_name_is_kept_at_sixty_characters() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    // A long name never refuses a sign in; it is kept at the cap.
    sign_in_with_device(&instance, "admin", &instance.password, &"x".repeat(200)).await;
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&admin))).await).await)
            .unwrap();
    let name = list[0]["name"].as_str().unwrap();
    assert_eq!(name.len(), 60);
    assert!(name.chars().all(|c| c == 'x'));
}

#[tokio::test]
async fn signing_out_removes_the_device() {
    let instance = Instance::new(false).await;
    let cookie = sign_in_with_device(&instance, "admin", &instance.password, "Pixel 10").await;
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/sign-out", "{}"),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // The device goes with its session.
    assert_eq!(device_count(&instance).await, 0);
}

#[tokio::test]
async fn a_phone_that_sets_its_own_password_keeps_its_device() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (_, otp) = instance.create_user(&admin, "liam").await;
    // The phone signs in with the one-time password under its name.
    let cookie = sign_in_with_device(&instance, "liam", &otp, "Pixel 10").await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}"}}"#, common::password()),
            ),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let fresh = cookie_of(&res);
    // The fresh session is listed once under the phone's name.
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&fresh))).await).await)
            .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(
        list[0]["name"],
        serde_json::Value::String("Pixel 10".to_owned())
    );
}

#[tokio::test]
async fn changing_the_password_keeps_the_callers_device_and_drops_the_others() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let (_, otp) = instance.create_user(&admin, "liam").await;
    // Liam sets his own password first, from a session that names no device.
    let plain = instance.sign_in_as("liam", &otp).await;
    let liam_password = common::password();
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{liam_password}"}}"#),
            ),
            &plain,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // Two devices of the same user: the one he changes the password from, and another.
    let _other = sign_in_with_device(&instance, "liam", &liam_password, "Pixel 10").await;
    let caller = sign_in_with_device(&instance, "liam", &liam_password, "Tablet 9").await;
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(
                    r#"{{"current":"{}","new":"{}"}}"#,
                    liam_password,
                    common::password()
                ),
            ),
            &caller,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let fresh = cookie_of(&res);
    // His own device is kept under its name; the other device is gone with its session.
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&fresh))).await).await)
            .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(
        list[0]["name"],
        serde_json::Value::String("Tablet 9".to_owned())
    );
    assert_eq!(device_count(&instance).await, 1);
}

#[tokio::test]
async fn a_removed_devices_cookie_no_longer_works() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let cookie = sign_in_with_device(&instance, "admin", &instance.password, "Pixel 10").await;
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&admin))).await).await)
            .unwrap();
    let id = list[0]["id"].as_i64().unwrap();
    let removed = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/devices/{id}"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(removed.status(), StatusCode::NO_CONTENT);
    // The device's cookie is its session, and the session is gone with the device.
    assert_eq!(
        instance
            .send(get("/api/devices", Some(&cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let me: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/auth/me", Some(&cookie))).await).await)
            .unwrap();
    assert_eq!(me["signed_in"], serde_json::Value::Bool(false));
    // The rows are gone too: the device goes with its session.
    assert_eq!(device_count(&instance).await, 0);
}

#[tokio::test]
async fn another_users_device_cannot_be_listed_or_removed() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let liam_password = common::password();
    let liam = instance.member(&admin, "liam", &liam_password).await;
    // Liam signs in under his own device name.
    let liam_cookie = sign_in_with_device(&instance, "liam", &liam_password, "Liam's Pixel").await;
    let liam_id: i64 =
        sqlx::query_scalar!(r#"SELECT id AS "id!" FROM users WHERE username = 'liam'"#)
            .fetch_one(&instance.state.db)
            .await
            .unwrap();
    let device_id: i64 = sqlx::query_scalar!(
        r#"SELECT id AS "id!" FROM devices WHERE user_id = ?"#,
        liam_id
    )
    .fetch_one(&instance.state.db)
    .await
    .unwrap();
    // The admin's own list is empty of Liam's device.
    let list: serde_json::Value =
        serde_json::from_str(&text(instance.send(get("/api/devices", Some(&admin))).await).await)
            .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 0);
    // The admin cannot remove it: it is as if it did not exist for them.
    let not_theirs = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/devices/{device_id}"), "{}"),
            &admin,
        ))
        .await;
    assert_eq!(not_theirs.status(), StatusCode::NOT_FOUND);
    // Liam can, and his own cookie then stops working.
    let removed = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/devices/{device_id}"), "{}"),
            &liam,
        ))
        .await;
    assert_eq!(removed.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        instance
            .send(get("/api/devices", Some(&liam_cookie)))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

/// Saves one or more settings as the admin.
async fn set(instance: &Instance, admin: &str, changes: &str) {
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/settings", changes),
            admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK, "{changes}");
}

async fn read_json(instance: &Instance, path: &str, cookie: &str) -> serde_json::Value {
    let res = instance.send(get(path, Some(cookie))).await;
    assert_eq!(res.status(), StatusCode::OK, "{path}");
    serde_json::from_str(&text(res).await).unwrap()
}

#[tokio::test]
async fn required_two_factor_holds_the_next_sign_in_until_it_is_on() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    let dana_password = common::password();
    let before = instance.member(&admin, "dana", &dana_password).await;
    set(&instance, &admin, r#"{"require_totp":true}"#).await;
    // A session from before goes on as it was.
    let status = |cookie: String| {
        let instance = &instance;
        async move {
            instance
                .send(get("/api/decks", Some(&cookie)))
                .await
                .status()
        }
    };
    assert_eq!(status(before).await, StatusCode::OK);
    // The next sign in can do nothing but set two factor up.
    let held = instance.sign_in_as("dana", &dana_password).await;
    let me = read_json(&instance, "/api/auth/me", &held).await;
    assert_eq!(me["must_set_totp"], true);
    assert_eq!(status(held.clone()).await, StatusCode::FORBIDDEN);
    let refused_new = format!(r#"{{"new":"{}"}}"#, common::password());
    for (method, path, body) in [
        (Method::POST, "/api/auth/password", refused_new.as_str()),
        (Method::GET, "/api/devices", "{}"),
    ] {
        let req = with_cookie(write(method, path, body), &held);
        assert_eq!(
            instance.send(req).await.status(),
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    // It has just signed in, so the password is not asked again; once on, the app opens.
    let secret = enable_totp(&instance, &held, <&str>::default()).await;
    assert_eq!(status(held.clone()).await, StatusCode::OK);
    assert_eq!(
        read_json(&instance, "/api/auth/me", &held).await["must_set_totp"],
        false
    );
    // It cannot be turned off again while it is required.
    let off = format!(r#"{{"password":"{dana_password}"}}"#);
    let res = instance
        .send(with_cookie(
            write(Method::POST, "/api/auth/totp/disable", &off),
            &held,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    // With two factor on, the next sign in is an ordinary one.
    let body = format!(
        r#"{{"username":"dana","password":"{}","code":"{}"}}"#,
        dana_password,
        next_code(&secret)
    );
    let res = instance
        .send(write(Method::POST, "/api/auth/sign-in", &body))
        .await;
    assert_eq!(status(cookie_of(&res)).await, StatusCode::OK);
}

#[tokio::test]
async fn a_new_user_sets_a_password_then_two_factor() {
    let instance = Instance::new(false).await;
    let admin = instance.sign_in().await;
    set(&instance, &admin, r#"{"require_totp":true}"#).await;
    let (_, otp) = instance.create_user(&admin, "dana").await;
    let first = instance.sign_in_as("dana", &otp).await;
    let me = read_json(&instance, "/api/auth/me", &first).await;
    assert_eq!(me["must_change_password"], true);
    assert_eq!(me["must_set_totp"], false, "the password comes first");
    let res = instance
        .send(with_cookie(
            write(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{}"}}"#, common::password()),
            ),
            &first,
        ))
        .await;
    let next = cookie_of(&res);
    let me: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(me["must_set_totp"], true);
    // Turning the rule off again lets the held session go.
    set(&instance, &admin, r#"{"require_totp":false}"#).await;
    assert_eq!(
        instance.send(get("/api/decks", Some(&next))).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn with_a_proxy_set_only_it_connects_and_visitors_are_counted_apart() {
    use axum::extract::ConnectInfo;
    let mut instance = Instance::new(false).await;
    instance.state.proxies = vec!["192.0.2.4".parse().unwrap()];
    let from = |peer: [u8; 4], visitor: &str, mut req: Request<Body>| {
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from((peer, 4000))));
        req.headers_mut()
            .insert("x-forwarded-for", visitor.parse().unwrap());
        instance.send(req)
    };
    let caddy = [192, 0, 2, 4];
    // Anyone else is refused, pages and open routes too, whatever they claim.
    for path in ["/", "/api/health", "/api/auth/me"] {
        let res = from([192, 0, 2, 5], "192.0.2.4", get(path, None)).await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{path}");
    }
    let wrong = || {
        write(
            Method::POST,
            "/api/auth/sign-in",
            &format!(
                r#"{{"username":"admin","password":"{}"}}"#,
                common::password()
            ),
        )
    };
    // One visitor runs out of attempts, changing what they claim to be each time.
    for i in 0..6 {
        let claim = format!("10.1.1.{i}, 203.0.113.7");
        let res = from(caddy, &claim, wrong()).await;
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }
    let res = from(caddy, "203.0.113.7", wrong()).await;
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    // Everyone else still signs in.
    let right = format!(
        r#"{{"username":"admin","password":"{}"}}"#,
        instance.password
    );
    let res = from(
        caddy,
        "203.0.113.8",
        write(Method::POST, "/api/auth/sign-in", &right),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
}

/// A deck of `owner`, read whole through its own route.
async fn deck_of(instance: &Instance, owner: &str, deck: i64) -> serde_json::Value {
    let res = instance
        .send(get(&format!("/api/decks/{deck}"), Some(owner)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    serde_json::from_str(&text(res).await).unwrap()
}

/// Patches a deck for its owner with a raw JSON body, and answers its status and body.
async fn patch_deck(
    instance: &Instance,
    owner: &str,
    deck: i64,
    body: &str,
) -> (StatusCode, serde_json::Value) {
    let res = instance
        .send(with_cookie(
            write(Method::PATCH, &format!("/api/decks/{deck}"), body),
            owner,
        ))
        .await;
    let status = res.status();
    let text = text(res).await;
    (
        status,
        serde_json::from_str(&text).unwrap_or(serde_json::Value::Null),
    )
}

#[tokio::test]
async fn deck_tags_are_trimmed_deduped_and_limited() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Tagged").await;

    // A new deck holds no tags.
    assert_eq!(
        deck_of(&instance, &owner, deck).await["tags"],
        serde_json::json!([])
    );

    // Trimmed, and doubles ignoring case dropped keeping the first.
    let (status, body) = patch_deck(
        &instance,
        &owner,
        deck,
        r#"{"tags":["  alpha  ","Beta","alpha"," gamma "]}"#,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tags"], serde_json::json!(["alpha", "Beta", "gamma"]));

    // The whole new list replaces the old one.
    let (status, body) = patch_deck(&instance, &owner, deck, r#"{"tags":["only"]}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tags"], serde_json::json!(["only"]));

    // A tag over the limit, and one blank after its trim: refused, and nothing changed.
    let long = "a".repeat(25);
    let many: Vec<String> = (1..=11).map(|i| format!("\"t{i}\"")).collect();
    for bad in [
        format!(r#"{{"tags":["{long}"]}}"#),
        r#"{"tags":["   "]}"#.to_owned(),
        format!(r#"{{"tags":[{}]}}"#, many.join(",")),
    ] {
        let (status, _) = patch_deck(&instance, &owner, deck, &bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        assert_eq!(
            deck_of(&instance, &owner, deck).await["tags"],
            serde_json::json!(["only"]),
            "a refused request changes nothing: {bad}"
        );
    }
}

#[tokio::test]
async fn tags_leave_updated_at_alone() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Timed").await;
    // An old time set straight in the database, so no waiting proves the point.
    sqlx::query("UPDATE decks SET updated_at = 1000 WHERE id = ?")
        .bind(deck)
        .execute(&instance.state.db)
        .await
        .unwrap();

    // Tags alone leave the deck where the list holds it.
    let (status, body) = patch_deck(&instance, &owner, deck, r#"{"tags":["one"]}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["updated_at"], serde_json::json!(1000));
    assert_eq!(body["tags"], serde_json::json!(["one"]));

    // A name still moves it, as ever.
    let (status, body) = patch_deck(&instance, &owner, deck, r#"{"name":"Renamed"}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["updated_at"].as_i64().unwrap() > 1000);
}

/// Puts a commander card on `deck` with Scryfall art in it, as the cover the lists answer today.
async fn seed_cover_card(instance: &Instance, deck: i64) {
    sqlx::query(
        "INSERT OR IGNORE INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES ('cover-card', 'oracle-cover', 'Sol Ring', '{\"name\":\"Sol Ring\",\"image_uris\":{\"art_crop\":\"https://cards.scryfall.io/art_crop/cover-card.jpg\"}}', 1)",
    )
    .execute(&instance.state.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (?, 'commander', 1, 'cover-card', 0)",
    )
    .bind(deck)
    .execute(&instance.state.db)
    .await
    .unwrap();
}

/// What the deck itself and the three lists answer for a deck's art, in order: the deck, the
/// owner's list, the others' list, and the game decks.
async fn cover_answers(
    instance: &Instance,
    owner: &str,
    other: &str,
    deck: i64,
) -> Vec<serde_json::Value> {
    vec![
        deck_of(instance, owner, deck).await["cover"].clone(),
        read_json(instance, "/api/decks", owner).await[0]["cover"].clone(),
        read_json(instance, "/api/decks/others", other).await[0]["cover"].clone(),
        read_json(instance, "/api/games/decks", other).await[0]["art"].clone(),
    ]
}

/// A deck's own chosen art: set, read back everywhere, and cleared.
#[tokio::test]
async fn a_chosen_cover_answers_everywhere_and_clears() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Covered").await;
    let other = instance.member(&owner, "dana", &common::password()).await;
    seed_cover_card(&instance, deck).await;

    // The deck itself answers only what is chosen, which is none yet; the lists answer the
    // lead card's Scryfall art as ever.
    let fallback = serde_json::json!("/img/scryfall/art_crop/cover-card.jpg");
    let answers = cover_answers(&instance, &owner, &other, deck).await;
    assert_eq!(answers[0], serde_json::json!(null));
    for a in &answers[1..] {
        assert_eq!(*a, fallback);
    }

    let chosen = "/img/scryfall/large/front/00/04/0004ea4a-0c34-4e11-83cb-bf775b19d4a8.jpg?v=3#crop=0,0,1,1;list=0.5,0.5;page=0.1,0.2;home=0.3,0.4;seat=0.5,0.6;card=11111111-2222-3333-4444-555555555555";
    let (status, body) = patch_deck(
        &instance,
        &owner,
        deck,
        &serde_json::json!({ "cover": chosen }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cover"], serde_json::json!(chosen));

    // The deck, the owner's list, the others' list and the game decks all answer it.
    let answers = cover_answers(&instance, &owner, &other, deck).await;
    for a in &answers {
        assert_eq!(*a, serde_json::json!(chosen));
    }

    // A name change reads the deck back with its chosen art intact.
    let (status, body) = patch_deck(&instance, &owner, deck, r#"{"name":"Covered too"}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cover"], serde_json::json!(chosen));

    // Cleared: all four answer as before, the card's art returning.
    let (status, body) = patch_deck(&instance, &owner, deck, r#"{"cover":""}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cover"], serde_json::json!(null));
    let answers = cover_answers(&instance, &owner, &other, deck).await;
    assert_eq!(answers[0], serde_json::json!(null));
    for a in &answers[1..] {
        assert_eq!(*a, fallback);
    }
}

#[tokio::test]
async fn chosen_cover_leaves_updated_at_alone_and_is_the_owners_to_set() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Timed Cover").await;
    let other = instance.member(&owner, "dana", &common::password()).await;

    let chosen =
        "/img/scryfall/large/front/00/04/0004ea4a-0c34-4e11-83cb-bf775b19d4a8.jpg#crop=0,0,1,1";
    let (status, _) = patch_deck(
        &instance,
        &owner,
        deck,
        &serde_json::json!({ "cover": chosen }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // An old time set straight in the database, so no waiting proves the point.
    sqlx::query("UPDATE decks SET updated_at = 1000 WHERE id = ?")
        .bind(deck)
        .execute(&instance.state.db)
        .await
        .unwrap();

    // Like tags, the chosen art leaves the deck where the list holds it.
    let again = "/img/mpc/abc?w=1200#crop=0,0,1,1";
    let (status, body) = patch_deck(
        &instance,
        &owner,
        deck,
        &serde_json::json!({ "cover": again }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["updated_at"], serde_json::json!(1000));
    assert_eq!(body["cover"], serde_json::json!(again));

    // Another user cannot set it: not found, and the stored one stays.
    let (status, _) = patch_deck(
        &instance,
        &other,
        deck,
        &serde_json::json!({ "cover": "/img/mpc/zzz?w=1200#crop=0,0,1,1" }).to_string(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        deck_of(&instance, &owner, deck).await["cover"],
        serde_json::json!(again)
    );
}

#[tokio::test]
async fn wrong_deck_art_addresses_are_refused_and_change_nothing() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Refused").await;

    // The chosen art answers the deck with crop alone or with any of the other parts, as long
    // as they keep their order after it.
    let uuid = "11111111-2222-3333-4444-555555555555";
    let with_card = format!("/img/mpc/a?w=1200#crop=0,0,1,1;card={uuid}");
    // The picture's ending may be on the address or off; both are the same picture.
    let with_card_jpg = format!("/img/mpc/a.jpg?w=1200#crop=0,0,1,1;card={uuid}");
    let accepted = [
        "/img/mpc/a?w=1200#crop=0,0,1,1",
        "/img/mpc/a?w=1200#crop=0.1,0.1,0.8,0.4;seat=0.5,0.4",
        with_card.as_str(),
        "/img/mpc/a.jpg?w=1200#crop=0,0,1,1",
        with_card_jpg.as_str(),
    ];
    for one in accepted {
        let (status, _) = patch_deck(
            &instance,
            &owner,
            deck,
            &serde_json::json!({ "cover": one }).to_string(),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{one}");
        assert_eq!(
            deck_of(&instance, &owner, deck).await["cover"],
            serde_json::json!(one),
            "{one}"
        );
    }

    // Each of these is refused with the one message, and the chosen art stays what it was.
    let too_long = format!("/img/mpc/{}?w=1200#crop=0,0,1,1", "a".repeat(380));
    let out_of_order = format!("/img/mpc/a?w=1200#crop=0,0,1,1;card={uuid};list=0.5,0.5");
    let bad = [
        "https://evil.example/img/scryfall/large/front/00/04/0004ea4a-0c34-4e11-83cb-bf775b19d4a8.jpg#crop=0,0,1,1",
        "//evil.example/a.jpg#crop=0,0,1,1",
        "/img/scryfall/large/front/../04/0004ea4a-0c34-4e11-83cb-bf775b19d4a8.jpg#crop=0,0,1,1",
        "javascript:alert(1)#crop=0,0,1,1",
        "/img/mpc/\"?w=1200#crop=0,0,1,1",
        // The ending is taken off once; a second one is no id.
        "/img/mpc/a.jpg.jpg?w=1200#crop=0,0,1,1",
        "/img/mpc/a?w=1200#list=0,0",
        "/img/mpc/a?w=1200#crop=0,0,1,2",
        "/img/mpc/a?w=1200#crop=0,0,1e-3,1",
        "/img/mpc/a?w=1200#crop=NaN,0,1,1",
        "/img/mpc/a?w=1200#crop=0,0,1,1;crop=0,0,1,1",
        "/img/mpc/a?w=1200#crop=0,0,1,1;zoom=0,0",
        out_of_order.as_str(),
        too_long.as_str(),
    ];
    for one in bad {
        let now = deck_of(&instance, &owner, deck).await["cover"].clone();
        let (status, body) = patch_deck(
            &instance,
            &owner,
            deck,
            &serde_json::json!({ "cover": one }).to_string(),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{one}");
        assert_eq!(
            body["error"],
            serde_json::json!("Invalid deck art"),
            "{one}"
        );
        assert_eq!(
            deck_of(&instance, &owner, deck).await["cover"],
            now,
            "a refused request changes nothing: {one}"
        );
    }
}

#[tokio::test]
async fn another_users_deck_reads_without_tags_or_misses() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Open").await;
    let (status, _) = patch_deck(&instance, &owner, deck, r#"{"tags":["beta","alpha"]}"#).await;
    assert_eq!(status, StatusCode::OK);

    let other = instance.member(&owner, "dana", &common::password()).await;
    // Every deck reads to every signed-in user, with the tags and the misses held back.
    let res = instance
        .send(get(&format!("/api/decks/{deck}"), Some(&other)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(body["mine"], false);
    assert_eq!(body["author"], "admin");
    assert_eq!(body["tags"], serde_json::json!([]));
    assert_eq!(body["misses"], serde_json::json!([]));

    // The owner still reads it whole, with the tags sorted ignoring case.
    let body = deck_of(&instance, &owner, deck).await;
    assert_eq!(body["mine"], true);
    assert_eq!(body["tags"], serde_json::json!(["alpha", "beta"]));
}

#[tokio::test]
async fn the_others_list_holds_other_peoples_decks() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let gus = instance.member(&owner, "gus", &common::password()).await;
    let liam = instance.member(&owner, "liam", &common::password()).await;
    let liam_id = user_id(&instance, &owner, "liam").await;
    // The owner holds one deck; gus holds two; liam one.
    instance.new_deck(&owner, "Mine").await;
    let gus_one = instance.new_deck(&gus, "Gus one").await;
    let gus_two = instance.new_deck(&gus, "Gus two").await;
    // Gus changed the second deck the later, so the newest change first order proves itself.
    sqlx::query("UPDATE decks SET updated_at = 2000 WHERE id = ?")
        .bind(gus_one)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("UPDATE decks SET updated_at = 3000 WHERE id = ?")
        .bind(gus_two)
        .execute(&instance.state.db)
        .await
        .unwrap();
    instance.new_deck(&liam, "Liam deck").await;

    // Liam reads the decks of the others only: by username ignoring case, and within a
    // user the newest change first, his own nowhere.
    let res = instance.send(get("/api/decks/others", Some(&liam))).await;
    assert_eq!(res.status(), StatusCode::OK);
    let list: Vec<serde_json::Value> = serde_json::from_str(&text(res).await).unwrap();
    let names: Vec<&str> = list.iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Mine", "Gus two", "Gus one"]);
    for d in &list {
        // The tags are the owner's alone and never leave with the list.
        assert_eq!(d["tags"], serde_json::json!([]));
        assert_ne!(d["user_id"].as_i64().unwrap(), liam_id);
        assert!(d["username"].is_string());
    }
    assert_eq!(list[0]["username"], "admin");
    assert_eq!(list[1]["username"], "gus");
    assert_eq!(list[2]["username"], "gus");

    // The owner's own deck is not in the owner's list either.
    let res = instance.send(get("/api/decks/others", Some(&owner))).await;
    let list: Vec<serde_json::Value> = serde_json::from_str(&text(res).await).unwrap();
    assert!(list.iter().all(|d| d["name"] != "Mine"));
    let names: Vec<&str> = list.iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Gus two", "Gus one", "Liam deck"]);
}

#[tokio::test]
async fn deleting_a_deck_deletes_its_tags() {
    let instance = Instance::new(false).await;
    let owner = instance.sign_in().await;
    let deck = instance.new_deck(&owner, "Doomed").await;
    let (status, _) = patch_deck(&instance, &owner, deck, r#"{"tags":["keep"]}"#).await;
    assert_eq!(status, StatusCode::OK);
    let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM deck_tags WHERE deck_id = ?")
        .bind(deck)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(tags, 1);
    let res = instance
        .send(with_cookie(
            write(Method::DELETE, &format!("/api/decks/{deck}"), ""),
            &owner,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM deck_tags WHERE deck_id = ?")
        .bind(deck)
        .fetch_one(&instance.state.db)
        .await
        .unwrap();
    assert_eq!(tags, 0);
}

#[tokio::test]
async fn one_address_cannot_use_up_every_passkey_sign_in() {
    let instance = Instance::new(false).await;
    let start = || {
        with_origin(
            write(Method::POST, "/api/auth/passkey/sign-in/start", "{}"),
            "https://aethertap.example",
        )
    };
    for _ in 0..20 {
        assert_eq!(instance.send(start()).await.status(), StatusCode::OK);
    }
    assert_eq!(
        instance.send(start()).await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    // Another address still can.
    let elsewhere = http::app(instance.state.clone())
        .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 77], 4000))))
        .oneshot(start())
        .await
        .unwrap();
    assert_eq!(elsewhere.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_restore_takes_more_than_a_mebibyte_and_nothing_else_new() {
    let instance = Instance::new(false).await;
    let cookie = instance.sign_in().await;
    // Past the restore cap is refused before reading.
    let big = Request::builder()
        .method(Method::POST)
        .uri("/api/backups/restore")
        .header(CSRF_HEADER, "1")
        .header(header::COOKIE, cookie.as_str())
        .header(
            header::CONTENT_LENGTH,
            (aethertap::backups::RESTORE_BODY_CAP + 1).to_string(),
        )
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        instance.send(big).await.status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    // A chunked restore with no length is refused there too.
    let chunked = Request::builder()
        .method(Method::POST)
        .uri("/api/backups/restore")
        .header(CSRF_HEADER, "1")
        .header(header::COOKIE, cookie.as_str())
        .header(header::TRANSFER_ENCODING, "chunked")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        instance.send(chunked).await.status(),
        StatusCode::LENGTH_REQUIRED
    );
    // Everywhere else on the backup paths the 1 MiB cap stays.
    for (method, path) in [
        (Method::PUT, "/api/backups"),
        (Method::POST, "/api/backups"),
    ] {
        let req = Request::builder()
            .method(method.clone())
            .uri(path)
            .header(CSRF_HEADER, "1")
            .header(header::COOKIE, cookie.as_str())
            .header(header::CONTENT_LENGTH, (2 * 1024 * 1024).to_string())
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            instance.send(req).await.status(),
            StatusCode::PAYLOAD_TOO_LARGE,
            "{method} {path}"
        );
    }
}
