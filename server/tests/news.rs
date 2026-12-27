//! The news feeds, stories and their pictures against the real router and a small local feed
//! server, under a news client whose address rule allows everything; the real rule is proven at
//! the end, where an address on the own network must be refused.
mod common;
use aethertap::identity::CSRF_HEADER;
use aethertap::{AppState, http, news};
use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use argon2::password_hash::phc::PasswordHash;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::extract::{Path, State};
use axum::http::{Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tempfile::TempDir;
use tower::ServiceExt;

/// The first bytes are all the sniffing looks at, so any bytes after them will do.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n the rest of a picture";
const GIF: &[u8] = b"GIF89a\0\0\0 the rest of a picture";

/// What the local feed server carries: whether it is broken, how many stories the changing feed
/// holds, how many pictures it has been asked for, and its own address.
#[derive(Clone)]
struct Env {
    broken: Arc<AtomicBool>,
    count: Arc<AtomicUsize>,
    /// Stories the undated feed puts on top, newest first.
    fresh: Arc<AtomicUsize>,
    asks: Arc<AtomicUsize>,
    base: String,
}

struct Fixture {
    _dir: TempDir,
    state: AppState,
    addr: String,
    port: String,
    broken: Arc<AtomicBool>,
    count: Arc<AtomicUsize>,
    fresh: Arc<AtomicUsize>,
    asks: Arc<AtomicUsize>,
    password: String,
}

impl Fixture {
    /// A fresh install, its news client permissive when asked, and the local feed server.
    async fn new(permissive: bool) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let port = listener.local_addr().unwrap().port().to_string();
        let broken = Arc::new(AtomicBool::new(false));
        let count = Arc::new(AtomicUsize::new(3));
        let fresh = Arc::new(AtomicUsize::new(0));
        let asks = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route("/feed.xml", get(feed))
            .route("/big.xml", get(big))
            .route("/busy.xml", get(busy))
            .route("/bulk.xml", get(bulk))
            .route("/quiet.xml", get(quiet))
            .route("/undated.xml", get(undated))
            .route("/noids.xml", get(no_ids))
            .route("/slow.xml", get(slow))
            .route("/loop", get(loop_around))
            .route("/page.html", get(page))
            .route("/plain.txt", get(plain))
            .route("/{*rest}", get(any_picture))
            .with_state(Env {
                broken: Arc::clone(&broken),
                count: Arc::clone(&count),
                fresh: Arc::clone(&fresh),
                asks: Arc::clone(&asks),
                base: addr.clone(),
            });
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let dir = TempDir::new().unwrap();
        let mut state = aethertap::start(dir.path()).await.unwrap();
        if permissive {
            // The rule of tests: every address is allowed, and nothing else changes.
            state.news = news::News::new(|_: IpAddr| true).unwrap();
        }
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
            _dir: dir,
            state,
            addr,
            port,
            broken,
            count,
            fresh,
            asks,
            password,
        }
    }

    fn router(&self) -> Router {
        http::app(self.state.clone())
            .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 9], 4000))))
    }

    async fn send(&self, req: Request<Body>) -> Response {
        self.router().oneshot(req).await.unwrap()
    }

    /// One call, answered with its status, its body, and the session cookie when it sets one.
    async fn call(
        &self,
        method: Method,
        path: &str,
        body: &str,
        cookie: Option<&str>,
    ) -> (StatusCode, String, Option<String>) {
        let is_get = matches!(method, Method::GET);
        let mut builder = Request::builder().method(method).uri(path);
        if !is_get {
            builder = builder
                .header(CSRF_HEADER, "1")
                .header(header::CONTENT_TYPE, "application/json");
        }
        if let Some(cookie) = cookie {
            builder = builder.header(header::COOKIE, cookie);
        }
        let req = builder.body(Body::from(body.to_owned())).unwrap();
        let res = self.send(req).await;
        let status = res.status();
        let cookie = res
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .map(|set| set.split(';').next().unwrap_or("").to_owned());
        let text = String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec())
            .unwrap();
        (status, text, cookie)
    }

    /// Signs in the admin and returns the session cookie.
    async fn sign_in(&self) -> String {
        let body = format!(r#"{{"username":"admin","password":"{}"}}"#, self.password);
        let (status, text, cookie) = self
            .call(Method::POST, "/api/auth/sign-in", &body, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        cookie.expect("a session cookie")
    }

    /// A signed in user of this name, with their own password already set.
    async fn member(&self, admin: &str, username: &str, password: &str) -> String {
        let (status, text, _) = self
            .call(
                Method::POST,
                "/api/users",
                &format!(r#"{{"username":"{username}"}}"#),
                Some(admin),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        let body: Value = serde_json::from_str(&text).unwrap();
        let otp = body["one_time_password"].as_str().unwrap().to_owned();
        let (status, text, cookie) = self
            .call(
                Method::POST,
                "/api/auth/sign-in",
                &format!(r#"{{"username":"{username}","password":"{otp}"}}"#),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        let otp_cookie = cookie.expect("a session cookie");
        let (status, text, renewed) = self
            .call(
                Method::POST,
                "/api/auth/password",
                &format!(r#"{{"new":"{password}"}}"#),
                Some(&otp_cookie),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        renewed.unwrap_or(otp_cookie)
    }

    /// One GET, answered with its status, its content type and its body.
    async fn get_raw(&self, cookie: &str, path: &str) -> (StatusCode, String, Vec<u8>) {
        let mut builder = Request::builder().uri(path);
        if !cookie.is_empty() {
            builder = builder.header(header::COOKIE, cookie);
        }
        let req = builder.body(Body::empty()).unwrap();
        let res = self.send(req).await;
        let status = res.status();
        let mime = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned();
        let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        (status, mime, bytes)
    }

    async fn get_json(&self, cookie: &str, path: &str) -> Value {
        let (status, mime, bytes) = self.get_raw(cookie, path).await;
        let text = String::from_utf8(bytes).unwrap();
        assert_eq!(status, StatusCode::OK, "{path}: {mime} {text}");
        serde_json::from_str(&text).unwrap()
    }

    /// Adds the feed at a path of the local server and returns it as it is answered.
    async fn add_feed(&self, admin: &str, path: &str) -> Value {
        let body = json!({ "url": format!("{}{path}", self.addr) }).to_string();
        let (status, text, _) = self
            .call(Method::POST, "/api/feeds", &body, Some(admin))
            .await;
        assert_eq!(status, StatusCode::OK, "{text}");
        serde_json::from_str(&text).unwrap()
    }

    /// Waits for the condition on `/api/news`, giving the background reads their turns.
    async fn waits_for(&self, cookie: &str, mut condition: impl FnMut(&Value) -> bool) -> bool {
        for _ in 0..100 {
            let news = self.get_json(cookie, "/api/news").await;
            if condition(&news) {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        false
    }
}

async fn feed(State(env): State<Env>) -> Response {
    if env.broken.load(Ordering::Relaxed) {
        return (StatusCode::INTERNAL_SERVER_ERROR, "broken").into_response();
    }
    rss(&feed_xml(&env))
}

/// The feed that changes size: as many stories as `count` says, each with a picture of its own.
async fn big(State(env): State<Env>) -> Response {
    let count = env.count.load(Ordering::Relaxed);
    rss(&big_xml(&env, count))
}

/// The busy feeds and the quiet one: stories a minute apart, so between the two busy feeds
/// more than the newest 60 hold, and the quiet one's stories are all older.
async fn busy() -> Response {
    rss(&minute_feed("Busy", 65, "Sat, 01 Jun 2024"))
}

async fn bulk() -> Response {
    rss(&minute_feed("Bulk", 45, "Sun, 02 Jun 2024"))
}

async fn quiet() -> Response {
    rss(&minute_feed("Quiet", 15, "Wed, 01 May 2024"))
}

/// A feed of `count` stories a minute apart on one day, the newest last in the file.
fn minute_feed(title: &str, count: usize, day: &str) -> String {
    let mut items = String::new();
    for i in 0..count {
        let h = i / 60;
        let m = i % 60;
        let _ = write!(
            items,
            r"
    <item>
      <title>{title} {i}</title>
      <link>https://example.com/{title}/{i}</link>
      <guid>{title}-{i}</guid>
      <pubDate>{day} {h:02}:{m:02}:00 +0000</pubDate>
      <description>A story.</description>
    </item>"
        );
    }
    format!(
        r#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>{title}</title>
    <link>https://example.com/{title}/</link>{items}
  </channel>
</rss>"#
    )
}

/// The feed with no dates at all: the stories it lists newest first, and however many brand
/// new ones `fresh` says on top of them.
async fn undated(State(env): State<Env>) -> Response {
    rss(&undated_xml(
        env.count.load(Ordering::Relaxed),
        env.fresh.load(Ordering::Relaxed),
    ))
}

/// The undated feed again, its stories without ids of their own.
async fn no_ids(State(env): State<Env>) -> Response {
    let xml = undated_xml(3, env.fresh.load(Ordering::Relaxed));
    let kept: Vec<&str> = xml.lines().filter(|l| !l.contains("<guid>")).collect();
    rss(&kept.join("\n"))
}

fn undated_xml(count: usize, fresh: usize) -> String {
    let mut items = String::new();
    for i in 0..fresh {
        let _ = write!(
            items,
            r"
    <item>
      <title>Fresh {i}</title>
      <link>https://example.com/undated/fresh{i}</link>
      <guid>fresh{i}</guid>
      <description>No date at all.</description>
    </item>"
        );
    }
    for i in 0..count {
        let _ = write!(
            items,
            r"
    <item>
      <title>Undated {i}</title>
      <link>https://example.com/undated/{i}</link>
      <guid>undated{i}</guid>
      <description>No date at all.</description>
    </item>"
        );
    }
    format!(
        r#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Undated</title>
    <link>https://example.com/undated/</link>{items}
  </channel>
</rss>"#
    )
}

/// A feed that takes its time: a read of it is still running when the test removes the feed
/// and puts another in its place.
async fn slow() -> Response {
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    rss(r#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Slow</title>
    <link>https://example.com/slow/</link>
    <item>
      <title>Slow story</title>
      <link>https://example.com/slow/1</link>
      <guid>s1</guid>
      <pubDate>Wed, 01 May 2024 00:00:00 +0000</pubDate>
      <description>A slow story.</description>
    </item>
  </channel>
</rss>"#)
}

/// A feed that never stops moving.
async fn loop_around() -> Response {
    (StatusCode::FOUND, [(header::LOCATION, "/loop")]).into_response()
}

async fn page() -> Response {
    (
        [(header::CONTENT_TYPE, "text/html")],
        "<!doctype html>\n<html><body><h1>A page</h1></body></html>",
    )
        .into_response()
}

async fn plain() -> Response {
    (
        [(header::CONTENT_TYPE, "text/plain")],
        "this is not a feed at all",
    )
        .into_response()
}

async fn any_picture(State(env): State<Env>, Path(rest): Path<String>) -> Response {
    env.asks.fetch_add(1, Ordering::Relaxed);
    let ext = std::path::Path::new(&rest)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => ([(header::CONTENT_TYPE, "image/png")], PNG.to_vec()).into_response(),
        "gif" => ([(header::CONTENT_TYPE, "image/gif")], GIF.to_vec()).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn rss(body: &str) -> Response {
    (
        [(header::CONTENT_TYPE, "application/rss+xml")],
        body.to_owned(),
    )
        .into_response()
}

/// The small feed: five stories kept, three skipped, one full, two pictures, one satire.
fn feed_xml(env: &Env) -> String {
    let long = "word ".repeat(100);
    format!(
        r#"<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>  Test   Feed  </title>
    <link>https://example.com/</link>
    <item>
      <title>First story</title>
      <link>https://example.com/first</link>
      <guid>g1</guid>
      <pubDate>Wed, 01 May 2024 00:00:00 +0000</pubDate>
      <media:thumbnail url="{base}/pic.png" />
      <description>&lt;p&gt;Hello &lt;a class=&quot;edhrecp__link-a&quot; content=&quot;Sol Ring&quot;&gt;Sol Ring&lt;/a&gt; world&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;a href=&quot;javascript:alert(2)&quot;&gt;no&lt;/a&gt;&lt;img src=&quot;{base}/body.png&quot; alt=&quot;body&quot;&gt;</description>
    </item>
    <item>
      <title>Second story</title>
      <link>https://example.com/second</link>
      <guid>g2</guid>
      <pubDate>Thu, 02 May 2024 00:00:00 +0000</pubDate>
      <category>Satire</category>
      <enclosure url="{base}/pic.gif" type="image/gif" />
      <description>The second story, a satire.</description>
    </item>
    <item>
      <title>No date story</title>
      <link>https://example.com/nodate</link>
      <guid>g3</guid>
      <description>No date at all.</description>
    </item>
    <item>
      <title>Future story</title>
      <link>https://example.com/future</link>
      <guid>g4</guid>
      <pubDate>Fri, 01 Jan 2055 00:00:00 +0000</pubDate>
      <description>A date in the future counts as now.</description>
    </item>
    <item>
      <title>Long story</title>
      <link>https://example.com/long</link>
      <guid>g8</guid>
      <pubDate>Fri, 03 May 2024 00:00:00 +0000</pubDate>
      <description>{long}</description>
    </item>
    <item>
      <title></title>
      <link>https://example.com/notitle</link>
      <guid>g5</guid>
      <description>No title at all.</description>
    </item>
    <item>
      <title>Bad link</title>
      <guid>g6</guid>
      <link>javascript:alert(3)</link>
      <description>No http link.</description>
    </item>
    <item>
      <title>No link</title>
      <guid>g7</guid>
      <description>Not even a link.</description>
    </item>
  </channel>
</rss>"#,
        base = env.base,
    )
}

/// The changing feed: `count` stories, the oldest first, each with a picture of its own.
fn big_xml(env: &Env, count: usize) -> String {
    let base = env.base.as_str();
    let mut items = String::new();
    for i in 0..count {
        let _ = write!(
            items,
            r#"
    <item>
      <title>Big {i}</title>
      <link>https://example.com/big/{i}</link>
      <guid>b{i}</guid>
      <pubDate>Wed, 01 May 2024 00:{i:02}:00 +0000</pubDate>
      <enclosure url="{base}/q{i}.png" type="image/png" />
      <description>A big story.</description>
    </item>"#
        );
    }
    format!(
        r#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Big</title>
    <link>https://example.com/big/</link>{items}
  </channel>
</rss>"#
    )
}

/// The key a picture is kept under: the hex SHA-256 of its address.
fn key_of(addr: &str, file: &str) -> String {
    hex::encode(Sha256::digest(format!("{addr}/{file}").as_bytes()))
}

fn picture_file(f: &Fixture, file: &str) -> std::path::PathBuf {
    f.state
        .data
        .join("img")
        .join("news")
        .join(key_of(&f.addr, file))
}

#[tokio::test]
async fn a_feed_is_added_with_its_stories_and_pictures() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let before = aethertap::time::now();
    let feed = f.add_feed(&admin, "/feed.xml").await;
    // The name is the title, trimmed and with its spaces collapsed.
    assert_eq!(feed["name"], json!("Test Feed"));
    assert_eq!(feed["stories"], json!(5));
    assert_eq!(feed["enabled"], json!(true));
    // One of its stories is full, so the feed is full.
    assert_eq!(feed["full"], json!(true));
    assert!(feed["read_at"].as_i64().unwrap() >= before);
    assert!(feed["error"].is_null());
    assert_eq!(feed["url"], json!(format!("{}/feed.xml", f.addr)));

    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(
        news["feeds"],
        json!([{"id": feed["id"], "name": "Test Feed"}])
    );
    assert_eq!(news["read_at"], feed["read_at"]);
    assert_eq!(news["failed"], json!([]));
    assert_eq!(news["reading"], json!(false));
    let stories = news["stories"].as_array().unwrap();
    assert_eq!(stories.len(), 5);
    // Newest first: the first story of May 1 stands behind the one of May 2.
    let at = |title: &str| {
        stories
            .iter()
            .position(|s| s["title"] == json!(title))
            .unwrap_or_else(|| panic!("no story {title}"))
    };
    assert!(at("First story") > at("Second story"));
    // The skipped ones are not there.
    assert!(!stories.iter().any(|s| s["title"] == json!("Bad link")));
    assert!(!stories.iter().any(|s| s["title"] == json!("No link")));
    // No date is the time first read; a date in the future counts as now.
    let nodate = stories
        .iter()
        .find(|s| s["title"] == json!("No date story"))
        .unwrap();
    assert!(nodate["published_at"].as_i64().unwrap() >= before);
    let future = stories
        .iter()
        .find(|s| s["title"] == json!("Future story"))
        .unwrap();
    assert!(future["published_at"].as_i64().unwrap() <= before + 120);
    // The satire is told; the picture is the item's own, keyed by its address.
    let second = stories
        .iter()
        .find(|s| s["title"] == json!("Second story"))
        .unwrap();
    assert_eq!(second["satire"], json!(true));
    assert_eq!(
        second["picture"],
        json!(format!("/img/news/{}", key_of(&f.addr, "pic.gif")))
    );
    let first = stories
        .iter()
        .find(|s| s["title"] == json!("First story"))
        .unwrap();
    assert_eq!(first["satire"], json!(false));
    assert_eq!(
        first["picture"],
        json!(format!("/img/news/{}", key_of(&f.addr, "pic.png")))
    );
    assert_eq!(first["feed"], json!("Test Feed"));
    assert_eq!(first["feed_id"], feed["id"]);
    // The long story's excerpt is cut at a word, at most 240 characters.
    let long = stories
        .iter()
        .find(|s| s["title"] == json!("Long story"))
        .unwrap();
    let excerpt = long["excerpt"].as_str().unwrap();
    assert!(excerpt.chars().count() <= 240);
    assert!(!excerpt.ends_with(' '));
    // The excerpt is the feed's own summary in plain text: the card's text, and no script.
    let first_excerpt = first["excerpt"].as_str().unwrap();
    assert!(
        first_excerpt.contains("Hello Sol Ring world"),
        "{first_excerpt}"
    );
    assert!(!first_excerpt.contains("alert"), "{first_excerpt}");

    // The story whole: markdown, and no outlet HTML in it.
    let id = first["id"].as_i64().unwrap();
    let detail = f.get_json(&admin, &format!("/api/news/{id}")).await;
    assert_eq!(detail["url"], json!("https://example.com/first"));
    assert_eq!(detail["full"], json!(false));
    let body = detail["body"].as_str().unwrap();
    assert!(body.contains("[Sol Ring](#card:Sol%20Ring)"), "{body}");
    assert!(
        body.contains(&format!(
            "![body](/img/news/{})",
            key_of(&f.addr, "body.png")
        )),
        "{body}"
    );
    assert!(!body.contains("alert"), "{body}");
    assert!(!body.contains("javascript:"), "{body}");
    assert!(!body.contains('<'), "{body}");

    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 1);
    assert_eq!(feeds[0]["stories"], json!(5));
}

#[tokio::test]
async fn the_picture_serves_and_an_unknown_key_is_not_found() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.add_feed(&admin, "/feed.xml").await;
    // Pictures are fetched only when one is looked at: the read fetched none.
    assert_eq!(
        f.asks.load(Ordering::Relaxed),
        0,
        "a picture was fetched at the read"
    );
    assert!(
        !picture_file(&f, "pic.png").exists(),
        "a picture file was kept at the read"
    );
    let news = f.get_json(&admin, "/api/news").await;
    let stories = news["stories"].as_array().unwrap();
    let first = stories
        .iter()
        .find(|s| s["title"] == json!("First story"))
        .unwrap();
    let picture = first["picture"].as_str().unwrap();
    let (status, mime, bytes) = f.get_raw(&admin, picture).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mime, "image/png");
    assert_eq!(bytes, PNG);
    // The ask fetched and kept it.
    assert!(f.asks.load(Ordering::Relaxed) >= 1);
    assert!(picture_file(&f, "pic.png").exists());
    // The gif of the second story serves as a gif.
    let second = stories
        .iter()
        .find(|s| s["title"] == json!("Second story"))
        .unwrap();
    let (status, mime, bytes) = f.get_raw(&admin, second["picture"].as_str().unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mime, "image/gif");
    assert_eq!(bytes, GIF);
    // A key nobody has is not found, and neither is a key of the wrong shape.
    for bad in [
        format!("/img/news/{}", "0".repeat(64)),
        "/img/news/nope".to_owned(),
    ] {
        let (status, _, _) = f.get_raw(&admin, &bad).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{bad}");
    }
    // Without a session, not even the shape is answered.
    let (status, _, _) = f.get_raw("", picture).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_repeat_address_is_refused() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.add_feed(&admin, "/feed.xml").await;
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": format!("{}/feed.xml", f.addr) }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(text.contains("That feed is already in the list"), "{text}");
    // Nothing was added for it.
    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_web_page_is_refused_with_its_words() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": format!("{}/page.html", f.addr) }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(
        text.contains("This address gives a web page, not a feed"),
        "{text}"
    );
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": format!("{}/plain.txt", f.addr) }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(text.contains("This address does not give a feed"), "{text}");
    // Nothing was added for either.
    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn a_broken_feed_keeps_its_stories_and_is_named() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let feed = f.add_feed(&admin, "/feed.xml").await;
    let news = f.get_json(&admin, "/api/news").await;
    let read_at = news["read_at"].as_i64().unwrap();
    let stories = news["stories"].as_array().unwrap().len();
    // The try was just now; make it due, and break the feed.
    f.broken.store(true, Ordering::Relaxed);
    sqlx::query("UPDATE feeds SET tried_at = 0")
        .execute(&f.state.db)
        .await
        .unwrap();
    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(news["reading"], json!(true));
    // The read behind the answer fails: the feed is named, its stories stay.
    assert!(
        f.waits_for(&admin, |news| news["failed"] == json!(["Test Feed"]))
            .await,
        "the broken feed was never named"
    );
    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(news["stories"].as_array().unwrap().len(), stories);
    assert_eq!(news["read_at"].as_i64().unwrap(), read_at);
    // The reason is stored short and plain, in the words the admin reads, and never carries
    // the address.
    let error: String = sqlx::query_scalar("SELECT error FROM feeds WHERE id = ?")
        .bind(feed["id"].as_i64().unwrap())
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert_eq!(error, "This address answered 500");
}

#[tokio::test]
async fn a_feed_turned_off_vanishes_and_comes_back_due() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let feed = f.add_feed(&admin, "/feed.xml").await;
    let id = feed["id"].as_i64().unwrap();
    let story = f.get_json(&admin, "/api/news").await["stories"][0]["id"]
        .as_i64()
        .unwrap();
    // Off: it and its stories vanish from the news, and the story is not found.
    let (status, text, _) = f
        .call(
            Method::PATCH,
            &format!("/api/feeds/{id}"),
            r#"{"enabled":false}"#,
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{text}");
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()["enabled"],
        json!(false)
    );
    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(news["feeds"], json!([]));
    assert_eq!(news["stories"], json!([]));
    assert!(news["read_at"].is_null());
    assert_eq!(news["failed"], json!([]));
    let (status, _, _) = f.get_raw(&admin, &format!("/api/news/{story}")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // On again: due at once, and the stories come back behind the answer.
    let (status, text, _) = f
        .call(
            Method::PATCH,
            &format!("/api/feeds/{id}"),
            r#"{"enabled":true}"#,
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{text}");
    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(news["reading"], json!(true));
    assert!(
        f.waits_for(&admin, |news| !news["stories"]
            .as_array()
            .unwrap()
            .is_empty())
            .await,
        "the stories never came back"
    );
    let news = f.get_json(&admin, "/api/news").await;
    assert_eq!(news["failed"], json!([]));
}

#[tokio::test]
async fn removing_a_feed_deletes_stories_and_picture_files() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let feed = f.add_feed(&admin, "/feed.xml").await;
    let id = feed["id"].as_i64().unwrap();
    // Three pictures the stories carry: the two of the stories and the body's one. None is
    // fetched at the read; each is fetched and kept when it is looked at.
    for file in ["pic.png", "pic.gif", "body.png"] {
        assert!(
            !picture_file(&f, file).exists(),
            "{file} was kept at the read"
        );
        let (status, _, _) = f
            .get_raw(&admin, &format!("/img/news/{}", key_of(&f.addr, file)))
            .await;
        assert_eq!(status, StatusCode::OK, "{file}");
        assert!(picture_file(&f, file).exists(), "{file} was not kept");
    }
    let (status, _, _) = f
        .call(
            Method::DELETE,
            &format!("/api/feeds/{id}"),
            "",
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // The stories go, and so do the picture files.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stories")
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
    for file in ["pic.png", "pic.gif", "body.png"] {
        assert!(!picture_file(&f, file).exists(), "{file} stayed");
    }
    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 0);
    // And an unknown feed is not found.
    let (status, _, _) = f
        .call(Method::DELETE, "/api/feeds/999", "", Some(&admin))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_41st_story_pushes_out_the_oldest() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.count.store(45, Ordering::Relaxed);
    let feed = f.add_feed(&admin, "/big.xml").await;
    assert_eq!(feed["stories"], json!(40));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stories")
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert_eq!(count, 40);
    let news = f.get_json(&admin, "/api/news").await;
    let stories = news["stories"].as_array().unwrap();
    assert_eq!(stories.len(), 40);
    assert!(stories.iter().any(|s| s["title"] == json!("Big 44")));
    assert!(stories.iter().any(|s| s["title"] == json!("Big 5")));
    for i in 0..5 {
        assert!(
            !stories
                .iter()
                .any(|s| s["title"] == json!(format!("Big {i}"))),
            "Big {i} stayed"
        );
    }
    // A pruned story's picture is no longer in the database: its key is not found, and no file
    // was ever kept for it, pictures being fetched only when one is looked at.
    let (status, _, _) = f
        .get_raw(&admin, &format!("/img/news/{}", key_of(&f.addr, "q0.png")))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!picture_file(&f, "q0.png").exists());
    // A kept story's picture serves, and its file is kept from then on.
    let kept = stories
        .iter()
        .find(|s| s["title"] == json!("Big 44"))
        .unwrap();
    let (status, _, _) = f.get_raw(&admin, kept["picture"].as_str().unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(picture_file(&f, "q44.png").exists());
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM story_pictures")
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert_eq!(rows, 40);
}

#[tokio::test]
async fn pruning_deletes_a_picture_file_that_was_fetched() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    // Three stories, each with a picture of its own; the oldest one's picture is fetched.
    let feed = f.add_feed(&admin, "/big.xml").await;
    let id = feed["id"].as_i64().unwrap();
    let (status, _, _) = f
        .get_raw(&admin, &format!("/img/news/{}", key_of(&f.addr, "q0.png")))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(picture_file(&f, "q0.png").exists());
    // The feed grows past the newest 40 and is read again: the oldest stories go, with the
    // picture file they carried.
    f.count.store(45, Ordering::Relaxed);
    sqlx::query("UPDATE feeds SET tried_at = 0 WHERE id = ?")
        .bind(id)
        .execute(&f.state.db)
        .await
        .unwrap();
    assert!(
        f.waits_for(&admin, |news| news["stories"].as_array().unwrap().len()
            == 40)
            .await,
        "the stories were never pruned"
    );
    // The file goes just after the stories do, so it gets a moment.
    let file = picture_file(&f, "q0.png");
    for _ in 0..100 {
        if !file.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!file.exists(), "the pruned story's picture file stayed");
    let (status, _, _) = f
        .get_raw(&admin, &format!("/img/news/{}", key_of(&f.addr, "q0.png")))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_story_without_a_date_keeps_its_first_time() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.add_feed(&admin, "/feed.xml").await;
    let news = f.get_json(&admin, "/api/news").await;
    let stories = news["stories"].as_array().unwrap();
    let story = |title: &str| {
        stories
            .iter()
            .find(|s| s["title"] == json!(title))
            .unwrap()
            .clone()
    };
    let nodate = story("No date story");
    let future = story("Future story");
    let id = f.get_json(&admin, "/api/feeds").await[0]["id"]
        .as_i64()
        .unwrap();
    // Read again: the story with no date, and the one with a date in the future, keep the
    // first time they were read instead of jumping to the top each half hour.
    sqlx::query("UPDATE feeds SET tried_at = 0 WHERE id = ?")
        .bind(id)
        .execute(&f.state.db)
        .await
        .unwrap();
    f.get_json(&admin, "/api/news").await;
    // Wait for the read behind the answer to finish, one way or the other.
    let mut tried: Option<i64> = None;
    for _ in 0..100 {
        tried = sqlx::query_scalar("SELECT tried_at FROM feeds WHERE id = ?")
            .bind(id)
            .fetch_one(&f.state.db)
            .await
            .unwrap();
        if tried.is_some_and(|t| t != 0) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        tried.is_some_and(|t| t != 0),
        "the feed was never read again"
    );
    let error: Option<String> = sqlx::query_scalar("SELECT error FROM feeds WHERE id = ?")
        .bind(id)
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert!(error.is_none(), "the read again failed: {error:?}");
    for (title, before) in [("No date story", &nodate), ("Future story", &future)] {
        let news = f.get_json(&admin, "/api/news").await;
        let again = news["stories"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["title"] == json!(title))
            .unwrap();
        assert_eq!(
            again["published_at"], before["published_at"],
            "{title} jumped"
        );
        assert_eq!(again["id"], before["id"], "{title} changed its id");
    }
}

#[tokio::test]
async fn the_words_of_a_failure_are_the_admins() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    // An address nothing answers at.
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": "http://127.0.0.1:1/feed" }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(text.contains("This address could not be reached"), "{text}");
    // A feed that keeps moving.
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": format!("{}/loop", f.addr) }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(text.contains("This feed moved too many times"), "{text}");
    // A feed that answers with an error.
    f.broken.store(true, Ordering::Relaxed);
    let (status, text, _) = f
        .call(
            Method::POST,
            "/api/feeds",
            &json!({ "url": format!("{}/feed.xml", f.addr) }).to_string(),
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{text}");
    assert!(text.contains("This address answered 500"), "{text}");
    // Nothing was added for any of them.
    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn any_signed_in_user_reads_the_news() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let dana = f.member(&admin, "dana", &common::password()).await;
    f.add_feed(&admin, "/feed.xml").await;
    let news = f.get_json(&dana, "/api/news").await;
    assert_eq!(news["stories"].as_array().unwrap().len(), 5);
    // Changing feeds is the admin's.
    for (method, path, body) in [
        (Method::GET, "/api/feeds", ""),
        (
            Method::POST,
            "/api/feeds",
            r#"{"url":"https://example.com/x"}"#,
        ),
        (Method::PATCH, "/api/feeds/1", r#"{"enabled":false}"#),
        (Method::DELETE, "/api/feeds/1", ""),
    ] {
        let (status, text, _) = f.call(method.clone(), path, body, Some(&dana)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {path}: {text}");
        assert!(text.contains("Only the admin can change this"), "{text}");
    }
}

#[tokio::test]
async fn a_non_public_address_is_refused_under_the_real_rule() {
    // The real rule: nothing on the own network, a literal or a name that leads to one.
    let f = Fixture::new(false).await;
    let admin = f.sign_in().await;
    for url in [
        format!("{}/feed.xml", f.addr),
        format!("http://localhost:{}/feed.xml", f.port),
        "http://[::1]/feed.xml".to_owned(),
        "http://10.0.0.1/".to_owned(),
        "http://192.168.1.1:8080/x".to_owned(),
    ] {
        let (status, text, _) = f
            .call(
                Method::POST,
                "/api/feeds",
                &json!({ "url": url }).to_string(),
                Some(&admin),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{url}: {text}");
        assert!(
            text.contains("This address is on your own network"),
            "{url}: {text}"
        );
    }
    // Not web addresses, and ones with a user or password, are refused as feeds.
    for url in ["ftp://example.com/x", "http://user:pass@example.com/"] {
        let (status, text, _) = f
            .call(
                Method::POST,
                "/api/feeds",
                &json!({ "url": url }).to_string(),
                Some(&admin),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{url}: {text}");
        assert!(
            text.contains("This address does not give a feed"),
            "{url}: {text}"
        );
    }
    // Nothing was added.
    let feeds = f.get_json(&admin, "/api/feeds").await;
    assert_eq!(feeds.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn a_quiet_outlet_keeps_its_newest_twelve_beside_busy_ones() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.add_feed(&admin, "/busy.xml").await;
    f.add_feed(&admin, "/bulk.xml").await;
    f.add_feed(&admin, "/quiet.xml").await;
    let news = f.get_json(&admin, "/api/news").await;
    let stories = news["stories"].as_array().unwrap();
    // The newest 60 of all feeds and the newest 12 of each: the quiet feed's fifteen are all
    // older than the 60 newest, so without its own dozen it would show nothing at all.
    assert_eq!(stories.len(), 72);
    let quiet = stories
        .iter()
        .filter(|s| s["feed"] == json!("Quiet"))
        .count();
    assert_eq!(quiet, 12);
    for i in 3..=14 {
        assert!(
            stories
                .iter()
                .any(|s| s["title"] == json!(format!("Quiet {i}"))),
            "Quiet {i} went out"
        );
    }
    for i in 0..3 {
        assert!(
            !stories
                .iter()
                .any(|s| s["title"] == json!(format!("Quiet {i}"))),
            "Quiet {i} stayed"
        );
    }
    // The busy feeds' newest are all there.
    assert!(stories.iter().any(|s| s["title"] == json!("Busy 64")));
    assert!(stories.iter().any(|s| s["title"] == json!("Bulk 44")));
}

#[tokio::test]
async fn a_feed_without_dates_keeps_its_own_order() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.count.store(41, Ordering::Relaxed);
    f.add_feed(&admin, "/undated.xml").await;
    let news = f.get_json(&admin, "/api/news").await;
    let titles: Vec<Value> = news["stories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].clone())
        .collect();
    // The feed lists them newest first and none has a date: Home keeps the feed's order.
    let want: Vec<Value> = (0..40).map(|i| json!(format!("Undated {i}"))).collect();
    assert_eq!(titles, want);
    // One new story on top and another read: the new one stands first, and the oldest kept
    // story is the one that goes, not one of the newest.
    f.fresh.store(1, Ordering::Relaxed);
    let id = f.get_json(&admin, "/api/feeds").await[0]["id"]
        .as_i64()
        .unwrap();
    sqlx::query("UPDATE feeds SET tried_at = 0 WHERE id = ?")
        .bind(id)
        .execute(&f.state.db)
        .await
        .unwrap();
    assert!(
        f.waits_for(&admin, |news| news["stories"][0]["title"]
            == json!("Fresh 0"))
            .await,
        "the new story never came to the top"
    );
    let news = f.get_json(&admin, "/api/news").await;
    let titles: Vec<Value> = news["stories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].clone())
        .collect();
    let mut want: Vec<Value> = vec![json!("Fresh 0")];
    want.extend((0..39).map(|i| json!(format!("Undated {i}"))));
    assert_eq!(titles, want);
}

#[tokio::test]
async fn a_story_kept_under_an_old_made_id_is_not_stored_again() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    f.add_feed(&admin, "/noids.xml").await;
    // As 0.0.2 left them: every story under a made id of up to 32 hex digits, with no
    // leading zeros.
    sqlx::query("UPDATE stories SET guid = substr(lower(hex(randomblob(16))), 1, 30 + id % 3)")
        .execute(&f.state.db)
        .await
        .unwrap();
    let before: Vec<i64> = sqlx::query_scalar("SELECT id FROM stories ORDER BY id")
        .fetch_all(&f.state.db)
        .await
        .unwrap();
    assert_eq!(before.len(), 3);
    f.fresh.store(1, Ordering::Relaxed);
    sqlx::query("UPDATE feeds SET tried_at = 0")
        .execute(&f.state.db)
        .await
        .unwrap();
    assert!(
        f.waits_for(&admin, |news| news["stories"][0]["title"]
            == json!("Fresh 0"))
            .await,
        "the feed was never read again"
    );
    let after: Vec<i64> = sqlx::query_scalar("SELECT id FROM stories ORDER BY id")
        .fetch_all(&f.state.db)
        .await
        .unwrap();
    assert_eq!(after.len(), 4, "only the new story is added");
    assert_eq!(after[..3], before[..], "the old stories keep their numbers");
}

#[tokio::test]
async fn a_read_of_a_removed_feed_stops_instead_of_landing_under_a_new_one() {
    let f = Fixture::new(true).await;
    let admin = f.sign_in().await;
    let feed = f.add_feed(&admin, "/slow.xml").await;
    let id = feed["id"].as_i64().unwrap();
    // A read of the feed runs behind the answer, and the feed is slow.
    sqlx::query("UPDATE feeds SET tried_at = 0 WHERE id = ?")
        .bind(id)
        .execute(&f.state.db)
        .await
        .unwrap();
    f.get_json(&admin, "/api/news").await;
    // While it runs, the feed is removed and another one takes its number.
    let (status, _, _) = f
        .call(
            Method::DELETE,
            &format!("/api/feeds/{id}"),
            "",
            Some(&admin),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    sqlx::query(
        "INSERT INTO feeds (id, name, url, enabled, added_at, read_at, tried_at)
         VALUES (?, 'Second', ?, 1, ?, NULL, NULL)",
    )
    .bind(id)
    .bind(format!("{}/feed.xml", f.addr))
    .bind(aethertap::time::now())
    .execute(&f.state.db)
    .await
    .unwrap();
    // The read ends: its stories are the removed feed's, so they stop and land nowhere.
    let mut landed = false;
    for _ in 0..100 {
        let error: Option<String> = sqlx::query_scalar("SELECT error FROM feeds WHERE id = ?")
            .bind(id)
            .fetch_one(&f.state.db)
            .await
            .unwrap();
        if error.is_some() {
            break;
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stories")
            .fetch_one(&f.state.db)
            .await
            .unwrap();
        if count > 0 {
            landed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        !landed,
        "the removed feed's stories landed under the new one"
    );
    // The stopped read names the address in both of its UPDATEs, so the feed that took the
    // number keeps no error from it.
    let error: Option<String> = sqlx::query_scalar("SELECT error FROM feeds WHERE id = ?")
        .bind(id)
        .fetch_one(&f.state.db)
        .await
        .unwrap();
    assert_eq!(
        error, None,
        "the stopped read wrote its reason on the new feed"
    );
}
