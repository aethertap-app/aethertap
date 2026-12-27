//! Sealed backups and their restore, proven against the real router and the real files.

mod common;

use std::net::SocketAddr;
use std::str::FromStr;

use aethertap::identity::CSRF_HEADER;
use aethertap::{AppState, http};
use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use argon2::password_hash::phc::PasswordHash;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use chacha20poly1305::{
    Key, KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use http_body_util::BodyExt;
use tempfile::TempDir;
use tower::ServiceExt;

struct Instance {
    dir: TempDir,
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
        sqlx::query("UPDATE users SET password_hash = ?, must_change = 0 WHERE id = 1")
            .bind(hash.to_string())
            .execute(&state.db)
            .await
            .unwrap();
        Self {
            dir,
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
        let body: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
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

    /// A deck of this name for the cookie's user.
    async fn new_deck(&self, cookie: &str, name: &str) -> serde_json::Value {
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
        serde_json::from_str(&text(res).await).unwrap()
    }

    /// Sets the backup passphrase, asking the account password.
    async fn set_passphrase(&self, admin: &str, passphrase: &str) -> serde_json::Value {
        let body = format!(
            r#"{{"password":"{}","passphrase":"{}"}}"#,
            self.password, passphrase
        );
        let res = self
            .send(with_cookie(
                write(Method::PUT, "/api/backups", &body),
                admin,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str(&text(res).await).unwrap()
    }

    /// Makes one backup now; the answer is the view.
    async fn make_now(&self, admin: &str) -> serde_json::Value {
        let res = self
            .send(with_cookie(write(Method::POST, "/api/backups", ""), admin))
            .await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str(&text(res).await).unwrap()
    }

    /// The view as GET answers it.
    async fn view(&self, admin: &str) -> serde_json::Value {
        let res = self.send(get("/api/backups", Some(admin))).await;
        assert_eq!(res.status(), StatusCode::OK);
        serde_json::from_str(&text(res).await).unwrap()
    }

    /// One kept backup's bytes.
    fn backup_file(&self, name: &str) -> Vec<u8> {
        std::fs::read(self.dir.path().join("backups").join(name)).unwrap()
    }

    /// The kept backup names, oldest first by name.
    fn backup_names(&self) -> Vec<String> {
        let dir = self.dir.path().join("backups");
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut names: Vec<String> = entries
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_type().is_ok_and(|t| t.is_file())
                    && e.file_name().to_string_lossy().starts_with("aethertap-")
                    && e.file_name().to_string_lossy().ends_with(".backup")
            })
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// The salt and the key this instance keeps for its next backup.
    async fn stored_key_material(&self) -> (Vec<u8>, Vec<u8>) {
        sqlx::query_as::<_, (Vec<u8>, Vec<u8>)>("SELECT salt, key FROM backups WHERE id = 1")
            .fetch_one(&self.state.db)
            .await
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
    res.headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with("aethertap_session="))
        .expect("a session cookie")
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

async fn text(res: axum::response::Response) -> String {
    String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap()
}

/// A restore request: the passphrase as one line of JSON, a newline, then the file's bytes.
fn restore_request(cookie: &str, passphrase: &str, file: &[u8]) -> Request<Body> {
    let mut body = format!("{}\n", serde_json::to_string(passphrase).unwrap()).into_bytes();
    body.extend_from_slice(file);
    Request::builder()
        .method(Method::POST)
        .uri("/api/backups/restore")
        .header(CSRF_HEADER, "1")
        .header(header::COOKIE, cookie)
        .body(Body::from(body))
        .unwrap()
}

async fn count(instance: &Instance, sql: &'static str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(&instance.state.db)
        .await
        .unwrap()
}

/// Seeds a second user's session, a deck with cards and tags, a print, a game, a changed
/// setting, and a story with its picture: what a backup must carry, and what it must not.
async fn seed(instance: &Instance) {
    let at: i64 = 1_700_000_000;
    sqlx::query("INSERT INTO cards (scryfall_id, name, data, fetched_at) VALUES ('card-one', 'Lightning Bolt', '{}', ?)")
        .bind(at)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO decks (id, name, created_at, updated_at, user_id) VALUES (1, 'Storm', ?, ?, 1)")
        .bind(at)
        .bind(at)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (1, 'main', 4, 'card-one', 0)")
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO deck_tags (deck_id, tag) VALUES (1, 'storm')")
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO prints (id, deck_id, name, sheet, slots, created_at, updated_at, user_id) VALUES (1, 1, 'Sheet', '{}', '[]', ?, ?, 1)")
        .bind(at)
        .bind(at)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO games (id, device_id, host, format, starting_life, layout, started_at, ended_at, turns, winner, created_at) VALUES (1, 'dev-1', 1, 'Legacy', 20, 'two', ?, ?, 3, 0, ?)")
        .bind(at)
        .bind(at + 100)
        .bind(at + 100)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO game_seats (game, seat, user, name, deck, deck_name, commanders, life, poison, out) VALUES (1, 0, 1, 'admin', 1, 'Storm', '[]', 20, 0, 0)")
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO settings (key, value) VALUES ('auto_tokens', 'false')")
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO feeds (id, name, url, added_at) VALUES (1, 'The Feed', 'https://example.com/feed', ?)")
        .bind(at)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO stories (id, feed_id, guid, title, url, published_at) VALUES (1, 1, 'g1', 'A story', 'https://example.com/1', ?)")
        .bind(at)
        .execute(&instance.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO story_pictures (story_id, key, url) VALUES (1, 'abc', 'https://example.com/1.png')")
        .execute(&instance.state.db)
        .await
        .unwrap();
    // A session of the member's, which must not travel.
    sqlx::query("INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at) VALUES ('gus-session', 2, ?, ?, ?)")
        .bind(at)
        .bind(at)
        .bind(at + 1000)
        .execute(&instance.state.db)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_backup_carries_the_instance_and_restores_it() {
    let source = Instance::new().await;
    let admin = source.sign_in().await;
    let member_password = common::password();
    let gus = source.member(&admin, "zephyrglide", &member_password).await;
    seed(&source).await;

    let passphrase = common::password();
    let view = source.set_passphrase(&admin, &passphrase).await;
    assert_eq!(view["on"], true);
    assert_eq!(view["keep"], 7);
    assert_eq!(view["backups"].as_array().unwrap().len(), 0);
    assert!(view["failed"].is_null());

    let view = source.make_now(&admin).await;
    let backups = view["backups"].as_array().unwrap();
    assert_eq!(backups.len(), 1, "{view}");
    let name = backups[0]["name"].as_str().unwrap().to_owned();
    assert!(
        name.starts_with("aethertap-") && name.ends_with(".backup"),
        "{name}"
    );
    assert!(backups[0]["size"].as_u64().unwrap() > 0);
    assert!(backups[0]["created_at"].as_i64().unwrap() > 0);
    assert!(view["failed"].is_null());
    let file = source.backup_file(&name);
    let (salt, key) = source.stored_key_material().await;
    assert_eq!(salt.len(), 16);
    assert_eq!(key.len(), 32);

    // The download carries the file and keeps it.
    let res = source
        .send(get(&format!("/api/backups/{name}"), Some(&admin)))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let disposition = res
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    assert!(disposition.contains(&name), "{disposition}");
    let downloaded = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(downloaded.as_ref(), file.as_slice());
    assert_eq!(
        source.backup_names().len(),
        1,
        "the download keeps the file"
    );

    // The key never reaches an answer, in any of its shapes.
    let answers = text(source.send(get("/api/backups", Some(&admin))).await).await;
    assert!(
        !answers.contains(&hex::encode(key.clone())),
        "the key is answered"
    );
    assert!(!answers.contains("salt"), "the salt is answered");

    // The file holds neither a username nor the passphrase in clear, and neither does what
    // unseals to: the server never keeps the passphrase.
    assert!(
        !file.windows(11).any(|w| w == b"zephyrglide".as_slice()),
        "the name travels in clear"
    );
    assert!(
        !file
            .windows(passphrase.len())
            .any(|w| w == passphrase.as_bytes()),
        "the passphrase travels in clear"
    );
    let plain = aethertap::backups::open_sealed(&key.try_into().unwrap(), &file).unwrap();
    assert!(
        !plain
            .windows(passphrase.len())
            .any(|w| w == passphrase.as_bytes()),
        "the passphrase is kept"
    );
    // What must not travel is not in the copy either.
    assert!(!plain.windows(11).any(|w| w == b"gus-session".as_slice()));

    // A fresh install takes it back.
    let fresh = Instance::new().await;
    let fresh_admin = fresh.sign_in().await;
    let res = fresh
        .send(restore_request(&fresh_admin, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let cookies: Vec<String> = res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| v.to_str().unwrap().to_owned())
        .collect();
    assert!(
        cookies.iter().any(|c| c.contains("Max-Age=0")),
        "{cookies:?}"
    );

    // All of it is there, and nothing that must not travel is.
    let new_admin = assert_carried(&fresh, &gus, &source.password, &member_password).await;

    // A new backup can be made there without setting the passphrase again.
    let view = fresh.make_now(&new_admin).await;
    assert_eq!(view["on"], true);
    assert_eq!(view["keep"], 7);
    assert_eq!(view["backups"].as_array().unwrap().len(), 1, "{view}");
    assert!(view["failed"].is_null());
}

/// Everything a backup carries is there after the restore, and nothing that must not is. The two
/// passwords are the ones the backup was made with, which the restore brought along.
async fn assert_carried(
    fresh: &Instance,
    gus: &str,
    admin_password: &str,
    member_password: &str,
) -> String {
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM users").await, 2);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM decks").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM deck_cards").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM deck_tags").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM prints").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM games").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM game_seats").await, 1);
    let auto_tokens: String =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = 'auto_tokens'")
            .fetch_one(&fresh.state.db)
            .await
            .unwrap();
    assert_eq!(auto_tokens, "false");
    // The feeds travel; the stories and their pictures do not.
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM feeds").await, 1);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM stories").await, 0);
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM story_pictures").await, 0);
    // No session survives, not the member's old one.
    assert_eq!(count(fresh, "SELECT COUNT(*) FROM sessions").await, 0);
    assert_eq!(
        fresh.send(get("/api/backups", Some(gus))).await.status(),
        StatusCode::UNAUTHORIZED
    );
    // Signing in with the old passwords works.
    let new_admin = fresh.sign_in_as("admin", admin_password).await;
    let _new_gus = fresh.sign_in_as("zephyrglide", member_password).await;
    // setup_done is true afterwards.
    let body = text(fresh.send(get("/api/settings", Some(&new_admin))).await).await;
    let settings: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(settings["values"]["setup_done"], true);
    new_admin
}

#[tokio::test]
async fn a_wrong_passphrase_a_flipped_byte_a_cut_file_and_a_stranger_all_say_their_piece() {
    let source = Instance::new().await;
    let admin = source.sign_in().await;
    let passphrase = common::password();
    source.set_passphrase(&admin, &passphrase).await;
    let view = source.make_now(&admin).await;
    let name = view["backups"][0]["name"].as_str().unwrap().to_owned();
    let file = source.backup_file(&name);

    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    // One flipped byte, far from the header.
    let mut flipped = file.clone();
    let at = flipped.len() - 20;
    flipped[at] ^= 1;
    // A cut file: the head is whole, the tail is gone.
    let cut = file[..file.len() / 2].to_vec();
    let cases = [
        ("wrong passphrase", common::password(), file.clone()),
        ("flipped byte", passphrase.clone(), flipped),
        ("cut file", passphrase.clone(), cut),
        (
            "not a backup",
            passphrase.clone(),
            b"just some bytes, not a backup at all".to_vec(),
        ),
    ];
    for (why, passphrase, bytes) in cases {
        let res = fresh
            .send(restore_request(&cookie, &passphrase, &bytes))
            .await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{why}");
        let expected = if why == "not a backup" {
            "Not an Aethertap backup"
        } else {
            "Wrong passphrase, or the file is damaged"
        };
        assert_eq!(
            text(res).await,
            format!(r#"{{"error":"{expected}"}}"#),
            "{why}"
        );
        // The fresh install is exactly as it was.
        assert_eq!(
            count(&fresh, "SELECT COUNT(*) FROM users").await,
            1,
            "{why}"
        );
        assert_eq!(
            count(&fresh, "SELECT COUNT(*) FROM decks").await,
            0,
            "{why}"
        );
        assert_eq!(
            count(
                &fresh,
                "SELECT COUNT(*) FROM settings WHERE key = 'setup_done'"
            )
            .await,
            0,
            "{why}"
        );
    }
    // Nothing is left of a failed run: no working folder, no half file.
    assert_eq!(fresh.backup_names(), Vec::<String>::new());
    assert!(
        !fresh
            .dir
            .path()
            .join("backups")
            .join("work-restore")
            .exists()
    );
}

#[tokio::test]
async fn a_file_from_a_newer_aethertap_says_so() {
    let source = Instance::new().await;
    let admin = source.sign_in().await;
    let passphrase = common::password();
    source.set_passphrase(&admin, &passphrase).await;
    let view = source.make_now(&admin).await;
    let name = view["backups"][0]["name"].as_str().unwrap().to_owned();
    let file = source.backup_file(&name);
    let (_salt, key) = source.stored_key_material().await;
    let key: [u8; 32] = key.try_into().unwrap();

    // The plaintext, with a migration version this build does not know, sealed again.
    let plain = aethertap::backups::open_sealed(&key, &file).unwrap();
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("newer.db");
    std::fs::write(&db, &plain).unwrap();
    let options =
        sqlx::sqlite::SqliteConnectOptions::from_str(&format!("sqlite://{}", db.display()))
            .unwrap();
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect_with(options)
        .await
        .unwrap();
    sqlx::query("INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (999, 'later', 1, x'', 0)")
        .execute(&pool)
        .await
        .unwrap();
    drop(pool);
    let newer = std::fs::read(&db).unwrap();

    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::copy(&mut std::io::Cursor::new(&newer), &mut encoder).unwrap();
    let gzip = encoder.finish().unwrap();
    let mut nonce = [0u8; 24];
    rand::fill(&mut nonce);
    let aad = [b"AETPBK01".as_slice(), file[8..24].to_vec().as_slice()].concat();
    let cipher = XChaCha20Poly1305::new(&Key::try_from(&key[..]).unwrap());
    let sealed = cipher
        .encrypt(
            &XNonce::try_from(nonce.as_slice()).unwrap(),
            Payload {
                msg: &gzip,
                aad: &aad,
            },
        )
        .unwrap();
    let mut forged = Vec::new();
    forged.extend_from_slice(b"AETPBK01");
    forged.extend_from_slice(&file[8..24]);
    forged.extend_from_slice(&nonce);
    forged.extend_from_slice(&sealed);

    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &forged))
        .await;
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        text(res).await,
        r#"{"error":"Made by a newer Aethertap. Update this one first"}"#
    );
    assert_eq!(count(&fresh, "SELECT COUNT(*) FROM users").await, 1);
    assert_eq!(
        count(
            &fresh,
            "SELECT COUNT(*) FROM settings WHERE key = 'setup_done'"
        )
        .await,
        0
    );
    assert!(
        !fresh
            .dir
            .path()
            .join("backups")
            .join("work-restore")
            .exists()
    );
}

#[tokio::test]
async fn a_restore_is_refused_once_setup_is_done_or_the_install_grew() {
    let source = Instance::new().await;
    let admin = source.sign_in().await;
    let passphrase = common::password();
    source.set_passphrase(&admin, &passphrase).await;
    let view = source.make_now(&admin).await;
    let name = view["backups"][0]["name"].as_str().unwrap().to_owned();
    let file = source.backup_file(&name);

    // Setup done.
    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    let res = fresh
        .send(with_cookie(
            write(Method::PUT, "/api/settings", r#"{"setup_done":true}"#),
            &cookie,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(text(res).await.contains("fresh install"));

    // A second user.
    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    fresh
        .member(&cookie, "zephyrglide", &common::password())
        .await;
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(text(res).await.contains("fresh install"));

    // A deck.
    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    fresh.new_deck(&cookie, "Storm").await;
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(text(res).await.contains("fresh install"));
}

#[tokio::test]
async fn the_oldest_goes_past_the_count_and_a_failure_deletes_nothing() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let passphrase = common::password();
    instance.set_passphrase(&admin, &passphrase).await;
    instance.make_now(&admin).await;
    // Age the file: a valid name from years ago, the same bytes.
    let dir = instance.dir.path().join("backups");
    let name = instance.backup_names().remove(0);
    std::fs::rename(
        dir.join(&name),
        dir.join("aethertap-20200101-000000.backup"),
    )
    .unwrap();
    instance.make_now(&admin).await;
    assert_eq!(instance.backup_names().len(), 2);

    // Keep one: the oldest goes past the count.
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/backups", r#"{"keep":1}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    let view: serde_json::Value = serde_json::from_str(&text(res).await).unwrap();
    assert_eq!(view["keep"], 1);
    instance.make_now(&admin).await;
    let names = instance.backup_names();
    assert_eq!(names.len(), 1, "{names:?}");
    assert_ne!(names[0], "aethertap-20200101-000000.backup", "{names:?}");

    // A failure: the working folder cannot be made, so the run refuses, and the file stays.
    std::fs::write(dir.join("work-backup"), b"blocked").unwrap();
    let view = instance.make_now(&admin).await;
    assert!(view["failed"].is_object(), "{view}");
    // A blocked working folder is an I/O error that is not a full disk: the plain words.
    assert_eq!(view["failed"]["error"].as_str(), Some("Server error"));
    assert!(view["failed"]["at"].as_i64().is_some());
    assert_eq!(
        instance.backup_names().len(),
        1,
        "a failure deletes nothing"
    );

    // The failure is kept and answered until a backup succeeds.
    let view = instance.view(&admin).await;
    assert!(view["failed"].is_object(), "{view}");
    std::fs::remove_file(dir.join("work-backup")).unwrap();
    let view = instance.make_now(&admin).await;
    assert!(view["failed"].is_null(), "{view}");
    assert_eq!(instance.backup_names().len(), 1);
}

#[tokio::test]
async fn names_that_walk_nowhere_are_not_found() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    for bad in [
        "..",
        "..%2Fsecret",
        "..%2F..%2Fetc%2Fpasswd",
        "secret",
        "aethertap-20200101-000000",
        "aethertap-20200101-000000.txt",
        "aethertap-2020013-000000.backup",
    ] {
        let path = format!("/api/backups/{bad}");
        assert_eq!(
            instance.send(get(&path, Some(&admin))).await.status(),
            StatusCode::NOT_FOUND,
            "GET {path}"
        );
        let req = with_cookie(write(Method::DELETE, &path, ""), &admin);
        assert_eq!(
            instance.send(req).await.status(),
            StatusCode::NOT_FOUND,
            "DELETE {path}"
        );
    }
    // A kept file goes when asked, and only it.
    let passphrase = common::password();
    instance.set_passphrase(&admin, &passphrase).await;
    instance.make_now(&admin).await;
    let name = instance.backup_names().remove(0);
    let req = with_cookie(
        write(Method::DELETE, &format!("/api/backups/{name}"), ""),
        &admin,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(instance.backup_names(), Vec::<String>::new());
}

#[tokio::test]
async fn the_passphrase_asks_for_the_password_and_older_files_keep_their_own() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let passphrase = common::password();
    // A wrong password refuses, and the session stays.
    let res = instance
        .send(with_cookie(
            write(
                Method::PUT,
                "/api/backups",
                &format!(
                    r#"{{"password":"{}","passphrase":"{}"}}"#,
                    common::password(),
                    common::password()
                ),
            ),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert_eq!(text(res).await, r#"{"error":"Wrong password"}"#);
    assert_eq!(
        instance
            .send(get("/api/backups", Some(&admin)))
            .await
            .status(),
        StatusCode::OK
    );
    // The rules.
    let too_short = format!(
        r#"{{"password":"{}","passphrase":"too short"}}"#,
        instance.password
    );
    for (body, want) in [
        (too_short.as_str(), "at least 12"),
        (r#"{"keep":0}"#, "Keep must be 1 to 365"),
        (r#"{"keep":366}"#, "Keep must be 1 to 365"),
        // The count alone needs a passphrase set first, and no password.
        (r#"{"keep":5}"#, "Set a passphrase first"),
    ] {
        let res = instance
            .send(with_cookie(
                write(Method::PUT, "/api/backups", body),
                &admin,
            ))
            .await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{body}");
        assert!(text(res).await.contains(want), "{body}");
    }
    // Setting it: the count comes with it.
    let view = instance
        .send(with_cookie(
            write(
                Method::PUT,
                "/api/backups",
                &format!(
                    r#"{{"password":"{}","passphrase":"{}","keep":30}}"#,
                    instance.password, passphrase
                ),
            ),
            &admin,
        ))
        .await;
    assert_eq!(view.status(), StatusCode::OK);
    let view: serde_json::Value = serde_json::from_str(&text(view).await).unwrap();
    assert_eq!(view["on"], true);
    assert_eq!(view["keep"], 30);
    let (_salt, key) = instance.stored_key_material().await;

    // A backup with the first passphrase.
    let view = instance.make_now(&admin).await;
    let name = view["backups"][0]["name"].as_str().unwrap().to_owned();
    let file = instance.backup_file(&name);

    // A new passphrase makes a new salt and key.
    let old_salt = instance.stored_key_material().await.0;
    let view = instance.set_passphrase(&admin, &common::password()).await;
    assert_eq!(view["keep"], 30, "the count stays");
    let (new_salt, new_key) = instance.stored_key_material().await;
    assert_ne!(old_salt, new_salt);
    assert_ne!(key, new_key);

    // Older files still open with the passphrase they were made with.
    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn the_check_makes_one_when_due_and_nothing_before_a_passphrase() {
    let instance = Instance::new().await;
    aethertap::backups::check(&instance.state).await.unwrap();
    assert!(!instance.dir.path().join("backups").exists());
    let admin = instance.sign_in().await;
    let passphrase = common::password();
    instance.set_passphrase(&admin, &passphrase).await;
    aethertap::backups::check(&instance.state).await.unwrap();
    assert_eq!(instance.backup_names().len(), 1);
    // The newest is not older than a day: nothing more.
    aethertap::backups::check(&instance.state).await.unwrap();
    assert_eq!(instance.backup_names().len(), 1);
    // And a file deleted leaves the instance due again.
    std::fs::remove_file(
        instance
            .dir
            .path()
            .join("backups")
            .join(instance.backup_names().remove(0)),
    )
    .unwrap();
    aethertap::backups::check(&instance.state).await.unwrap();
    assert_eq!(instance.backup_names().len(), 1);
}

#[tokio::test]
async fn a_backup_with_a_date_in_the_future_neither_blocks_nor_counts() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let passphrase = common::password();
    instance.set_passphrase(&admin, &passphrase).await;
    let res = instance
        .send(with_cookie(
            write(Method::PUT, "/api/backups", r#"{"keep":1}"#),
            &admin,
        ))
        .await;
    assert_eq!(res.status(), StatusCode::OK);
    // One file from years ago and one from a date yet to come, as a clock once wrong would
    // leave behind.
    let dir = instance.dir.path().join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("aethertap-20200101-000000.backup"), b"old").unwrap();
    std::fs::write(dir.join("aethertap-20990101-000000.backup"), b"future").unwrap();
    // The check is due: the newest that is not in the future is years old.
    aethertap::backups::check(&instance.state).await.unwrap();
    let names = instance.backup_names();
    // The old file goes past the count; the future one is not deleted and counts for nothing.
    assert!(
        !names.contains(&"aethertap-20200101-000000.backup".to_owned()),
        "{names:?}"
    );
    assert!(
        names.contains(&"aethertap-20990101-000000.backup".to_owned()),
        "{names:?}"
    );
    assert_eq!(names.len(), 2, "{names:?}");
    // The newest that is not in the future is now: the next check makes nothing.
    aethertap::backups::check(&instance.state).await.unwrap();
    assert_eq!(instance.backup_names().len(), 2);
}

/// A database as it was before the deck cards' numbers changed: the first migration alone, an
/// account, two decks with cards between them. Its bytes are what an older Aethertap backed up.
async fn old_install_bytes() -> Vec<u8> {
    let dir = TempDir::new().unwrap();
    let file = dir.path().join("old.db");
    let options =
        sqlx::sqlite::SqliteConnectOptions::from_str(&format!("sqlite://{}", file.display()))
            .unwrap()
            .create_if_missing(true);
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect_with(options)
        .await
        .unwrap();
    let migrations = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let all = sqlx::migrate::Migrator::new(migrations).await.unwrap();
    sqlx::migrate::Migrator::with_migrations(
        all.migrations
            .iter()
            .filter(|m| m.version == 1)
            .cloned()
            .collect(),
    )
    .run(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO users (id, username, password_hash, must_change, created_at) VALUES (1, 'admin', 'old-hash', 0, 1)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO cards (scryfall_id, name, data, fetched_at) VALUES ('c1', 'Card One', '{}', 1), ('c2', 'Card Two', '{}', 1)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO decks (id, name, created_at, updated_at, user_id) VALUES (1, 'Deck A', 1, 1, 1), (2, 'Deck B', 1, 1, 1)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (1, 'commander', 1, 'c1', 0), (1, 'main', 4, 'c2', 1), (2, 'main', 2, 'c1', 0), (2, 'side', 1, 'c2', 5)")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    std::fs::read(&file).unwrap()
}

#[tokio::test]
async fn a_backup_made_before_the_card_numbers_change_restores_with_its_cards() {
    let plain = old_install_bytes().await;
    // A real instance's passphrase and the key derived under its salt: the file carries that
    // salt, so the restore derives the same key from it.
    let source = Instance::new().await;
    let admin = source.sign_in().await;
    let passphrase = common::password();
    source.set_passphrase(&admin, &passphrase).await;
    let (salt, key) = source.stored_key_material().await;
    let key: [u8; 32] = key.try_into().unwrap();

    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::copy(&mut std::io::Cursor::new(&plain), &mut encoder).unwrap();
    let gzip = encoder.finish().unwrap();
    let mut nonce = [0u8; 24];
    rand::fill(&mut nonce);
    let aad = [b"AETPBK01".as_slice(), salt.as_slice()].concat();
    let cipher = XChaCha20Poly1305::new(&Key::try_from(&key[..]).unwrap());
    let sealed = cipher
        .encrypt(
            &XNonce::try_from(nonce.as_slice()).unwrap(),
            Payload {
                msg: &gzip,
                aad: &aad,
            },
        )
        .unwrap();
    let mut file = Vec::new();
    file.extend_from_slice(b"AETPBK01");
    file.extend_from_slice(&salt);
    file.extend_from_slice(&nonce);
    file.extend_from_slice(&sealed);

    let fresh = Instance::new().await;
    let cookie = fresh.sign_in().await;
    let res = fresh
        .send(restore_request(&cookie, &passphrase, &file))
        .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT, "{}", text(res).await);
    // Every card is there, under its number and its deck.
    assert_eq!(count(&fresh, "SELECT COUNT(*) FROM deck_cards").await, 4);
    assert_eq!(count(&fresh, "SELECT COUNT(*) FROM decks").await, 2);
    // And the numbers are not given out again: a card made after the restore takes a new one.
    sqlx::query("DELETE FROM deck_cards WHERE id = 4")
        .execute(&fresh.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position) VALUES (1, 'main', 1, 'c1', 9)")
        .execute(&fresh.state.db)
        .await
        .unwrap();
    let id: i64 = sqlx::query_scalar("SELECT id FROM deck_cards WHERE position = 9")
        .fetch_one(&fresh.state.db)
        .await
        .unwrap();
    assert_eq!(id, 5, "the deleted number was given out again");
}

#[tokio::test]
async fn a_delete_of_the_last_file_leaves_the_instance_on() {
    let instance = Instance::new().await;
    let admin = instance.sign_in().await;
    let passphrase = common::password();
    instance.set_passphrase(&admin, &passphrase).await;
    instance.make_now(&admin).await;
    let name = instance.backup_names().remove(0);
    let req = with_cookie(
        write(Method::DELETE, &format!("/api/backups/{name}"), ""),
        &admin,
    );
    assert_eq!(instance.send(req).await.status(), StatusCode::NO_CONTENT);
    let view = instance.view(&admin).await;
    assert_eq!(view["on"], true);
    assert_eq!(view["backups"].as_array().unwrap().len(), 0);
}
