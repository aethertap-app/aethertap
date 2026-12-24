//! Every call to a service Aethertap does not own goes through here: one HTTP client, each source
//! paced under its published limit, answers kept with a lifetime, and a source that asks Aethertap
//! to slow down paused across restarts.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::{Method, StatusCode, header};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tokio::time::Instant;

use crate::error::{AppError, AppResult};
use crate::identity::user_agent;
use crate::time::{DAY, now};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Source {
    Scryfall,
    MpcAutofill,
    CommanderSpellbook,
    MtgJson,
}

impl Source {
    pub const ALL: [Self; 4] = [
        Self::Scryfall,
        Self::MpcAutofill,
        Self::CommanderSpellbook,
        Self::MtgJson,
    ];

    pub const fn key(self) -> &'static str {
        match self {
            Self::Scryfall => "scryfall",
            Self::MpcAutofill => "mpc-autofill",
            Self::CommanderSpellbook => "commander-spellbook",
            Self::MtgJson => "mtgjson",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Scryfall => "Scryfall",
            Self::MpcAutofill => "MPC Autofill",
            Self::CommanderSpellbook => "Commander Spellbook",
            Self::MtgJson => "MTGJSON",
        }
    }

    /// The least time between two requests. Scryfall allows two a second on search, named and
    /// collection, the endpoints Aethertap calls (its images on scryfall.io are not limited, and
    /// do not come through here); MPC Autofill publishes no limit and gets one a second.
    const fn spacing(self) -> Duration {
        match self {
            // Two a second exactly let jitter on the way bring two inside one second, and
            // Scryfall asked to slow down; a margin keeps it under.
            Self::Scryfall => Duration::from_millis(650),
            // MPC Autofill, Commander Spellbook and MTGJSON publish no limit; at two a second
            // MPC Autofill asked to slow down, so all keep to one a second.
            Self::MpcAutofill | Self::CommanderSpellbook | Self::MtgJson => {
                Duration::from_millis(1000)
            }
        }
    }

    const fn index(self) -> usize {
        match self {
            Self::Scryfall => 0,
            Self::MpcAutofill => 1,
            Self::CommanderSpellbook => 2,
            Self::MtgJson => 3,
        }
    }
}

/// How long a pause lasts when a source asks to slow down without saying for how long.
const DEFAULT_PAUSE: i64 = 60;
/// The longest pause a request waits out rather than refuses, in seconds.
const WAIT_OUT: i64 = 60;
/// How long an answer is kept past its date, as the images are past their last use.
const KEEP_STALE: i64 = 10 * DAY;
/// The most read of one answer, data or picture; a longer one is refused.
pub const ANSWER_CAP: usize = 64 * 1024 * 1024;

/// Why an answer's body was not read whole.
#[derive(Debug)]
pub enum Unread {
    TooLarge,
    Failed(reqwest::Error),
}

/// Reads an answer's body, counted while it comes in and never trusted from Content-Length:
/// reading stops as soon as it is past `cap`.
pub async fn read_capped(response: &mut reqwest::Response, cap: usize) -> Result<Vec<u8>, Unread> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(Unread::Failed)? {
        if bytes.len() + chunk.len() > cap {
            return Err(Unread::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Clone)]
pub struct Outside {
    db: SqlitePool,
    client: reqwest::Client,
    /// The earliest time each source may be asked again, one per source of `Source::ALL`.
    next: Arc<[tokio::sync::Mutex<Instant>]>,
    /// Refreshes running behind a stale answer, so each runs once however many ask.
    refreshing: Arc<Mutex<HashSet<(Source, String)>>>,
}

/// Whether a caller waits for a fresh answer or takes a stale one at once.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Freshness {
    /// A page: a stale answer at once, one refresh behind it.
    Page,
    /// A background job: waits for the fresh answer.
    Fresh,
}

pub struct Request {
    pub source: Source,
    pub method: Method,
    pub url: String,
    pub body: Option<Value>,
    pub lifetime: Duration,
}

impl Request {
    pub fn get(source: Source, url: impl Into<String>, lifetime: Duration) -> Self {
        Self {
            source,
            method: Method::GET,
            url: url.into(),
            body: None,
            lifetime,
        }
    }

    pub fn post(source: Source, url: impl Into<String>, body: Value, lifetime: Duration) -> Self {
        Self {
            source,
            method: Method::POST,
            url: url.into(),
            body: Some(body),
            lifetime,
        }
    }

    fn cache_key(&self) -> String {
        let mut h = Sha256::new();
        h.update(self.method.as_str());
        h.update(b" ");
        h.update(&self.url);
        if let Some(body) = &self.body {
            h.update(b"\n");
            h.update(body.to_string());
        }
        hex::encode(h.finalize())
    }
}

impl Outside {
    pub fn new(db: SqlitePool) -> AppResult<Self> {
        let client = reqwest::Client::builder()
            .user_agent(user_agent())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let start = Instant::now();
        Ok(Self {
            db,
            client,
            next: (0..Source::ALL.len())
                .map(|_| tokio::sync::Mutex::new(start))
                .collect(),
            refreshing: Arc::default(),
        })
    }

    /// The one HTTP client, for callers that stream, such as the image proxy.
    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    /// An answer as JSON, from the cache while it is fresh.
    pub async fn json(&self, req: Request, freshness: Freshness) -> AppResult<Value> {
        let key = req.cache_key();
        let source = req.source.key();
        let at = now();
        let cached = sqlx::query!(
            "SELECT body, expires_at FROM outside_cache WHERE source = ? AND key = ?",
            source,
            key
        )
        .fetch_optional(&self.db)
        .await?;
        if let Some(row) = &cached {
            if row.expires_at > at {
                return parse(&row.body);
            }
            if freshness == Freshness::Page {
                self.refresh_behind(req, key);
                return parse(&row.body);
            }
        }
        match self.fetch_and_keep(&req, &key).await {
            Ok(v) => Ok(v),
            // A failed refresh keeps the old answer.
            Err(e) => match cached {
                Some(row) if !matches!(e, AppError::Paused { .. }) => parse(&row.body),
                _ => Err(e),
            },
        }
    }

    /// Deletes the answers that went out of date more than ten days ago. Until then one still
    /// stands in when its service cannot be reached.
    pub async fn tidy(&self) {
        let cutoff = now() - KEEP_STALE;
        if let Err(e) = sqlx::query!("DELETE FROM outside_cache WHERE expires_at < ?", cutoff)
            .execute(&self.db)
            .await
        {
            tracing::warn!("old answers were not deleted: {e}");
        }
    }

    fn refresh_behind(&self, req: Request, key: String) {
        {
            let mut running = self
                .refreshing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !running.insert((req.source, key.clone())) {
                return;
            }
        }
        let this = self.clone();
        tokio::spawn(async move {
            if let Err(e) = this.fetch_and_keep(&req, &key).await {
                tracing::warn!("{} refresh failed: {e}", req.source.label());
            }
            this.refreshing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&(req.source, key));
        });
    }

    async fn fetch_and_keep(&self, req: &Request, key: &str) -> AppResult<Value> {
        let body = self.send(req).await?;
        let value = parse(&body)?;
        let source = req.source.key();
        let at = now();
        let expires = at + i64::try_from(req.lifetime.as_secs()).unwrap_or(i64::MAX / 2);
        sqlx::query!(
            "INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (source, key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at,
                 expires_at = excluded.expires_at",
            source,
            key,
            body,
            at,
            expires
        )
        .execute(&self.db)
        .await?;
        Ok(value)
    }

    /// Sends one request, paced and honouring a pause. Answers the body as text. A request told
    /// to slow down for a minute or less tries once more after the pause, rather than fail.
    async fn send(&self, req: &Request) -> AppResult<String> {
        match self.send_once(req).await {
            Err(AppError::Paused {
                retry_after_secs, ..
            }) if i64::try_from(retry_after_secs).is_ok_and(|s| s <= WAIT_OUT) => {
                self.send_once(req).await
            }
            other => other,
        }
    }

    async fn send_once(&self, req: &Request) -> AppResult<String> {
        self.check_pause(req.source).await?;
        self.wait_turn(req.source).await;
        let mut builder = self
            .client
            .request(req.method.clone(), &req.url)
            .header(header::ACCEPT, "application/json");
        if let Some(body) = &req.body {
            builder = builder.json(body);
        }
        let mut response = builder
            .send()
            .await
            .map_err(|e| faulty(req.source, &e.to_string()))?;
        let status = response.status();
        if status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::SERVICE_UNAVAILABLE {
            let wait = retry_after(response.headers());
            if status == StatusCode::TOO_MANY_REQUESTS || wait.is_some() {
                return Err(self.pause(req.source, wait.unwrap_or(DEFAULT_PAUSE)).await);
            }
        }
        let bytes = read_capped(&mut response, ANSWER_CAP)
            .await
            .map_err(|e| match e {
                Unread::TooLarge => faulty(req.source, "the answer is too large"),
                Unread::Failed(e) => faulty(req.source, &e.to_string()),
            })?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if !status.is_success() {
            return Err(AppError::Outside {
                service: req.source.label(),
                status: status.as_u16(),
                detail: detail(&text),
            });
        }
        Ok(text)
    }

    async fn wait_turn(&self, source: Source) {
        let mut next = self.next[source.index()].lock().await;
        let now = Instant::now();
        let slot = (*next).max(now);
        *next = slot + source.spacing();
        drop(next);
        tokio::time::sleep_until(slot).await;
    }

    /// Honours a pause: a short one is waited out, so an import or a search finishes late rather
    /// than fails; a long one is refused at once.
    async fn check_pause(&self, source: Source) -> AppResult<()> {
        let key = source.key();
        let until = sqlx::query_scalar!("SELECT until FROM source_pauses WHERE source = ?", key)
            .fetch_optional(&self.db)
            .await?;
        match until {
            Some(until) if until > now() && until - now() <= WAIT_OUT => {
                let secs = u64::try_from(until - now()).unwrap_or(1).max(1);
                tokio::time::sleep(Duration::from_secs(secs)).await;
                Ok(())
            }
            Some(until) if until > now() => Err(AppError::Paused {
                service: source.label(),
                retry_after_secs: u64::try_from(until - now()).unwrap_or(1).max(1),
            }),
            _ => Ok(()),
        }
    }

    async fn pause(&self, source: Source, secs: i64) -> AppError {
        let key = source.key();
        let until = now() + secs;
        let stored = sqlx::query!(
            "INSERT INTO source_pauses (source, until) VALUES (?, ?)
             ON CONFLICT (source) DO UPDATE SET until = excluded.until",
            key,
            until
        )
        .execute(&self.db)
        .await;
        if let Err(e) = stored {
            return AppError::from(e);
        }
        tracing::warn!("{} asked to slow down; paused for {secs} s", source.label());
        AppError::Paused {
            service: source.label(),
            retry_after_secs: u64::try_from(secs).unwrap_or(1).max(1),
        }
    }
}

fn parse(body: &str) -> AppResult<Value> {
    serde_json::from_str(body).map_err(|e| AppError::Internal(format!("answer is not JSON: {e}")))
}

fn faulty(source: Source, error: &str) -> AppError {
    AppError::Outside {
        service: source.label(),
        status: 0,
        detail: error.to_owned(),
    }
}

/// The error text a service gave, cut short; Scryfall puts it in `details`.
fn detail(body: &str) -> String {
    let from_json = serde_json::from_str::<Value>(body).ok().and_then(|v| {
        v.get("details")
            .or_else(|| v.get("detail"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let text = from_json.unwrap_or_else(|| body.chars().take(200).collect());
    text.trim().to_owned()
}

/// Seconds a `Retry-After` header asks for, when it gives a number.
fn retry_after(headers: &header::HeaderMap) -> Option<i64> {
    headers
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<i64>().ok())
        .map(|s| s.clamp(1, 24 * 60 * 60))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_answer_past_the_cap_is_not_read_to_its_end() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        // Every visitor gets an answer with no length that never ends, until they hang up; the
        // first line asked for says how much of it to send at all.
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut asked = [0; 1024];
                    let n = stream.read(&mut asked).await.unwrap_or(0);
                    let head = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(head.as_bytes()).await;
                    if String::from_utf8_lossy(&asked[..n]).starts_with("GET /short") {
                        let _ = stream.write_all(&[b'x'; 1000]).await;
                        return;
                    }
                    while stream.write_all(&[b'x'; 1000]).await.is_ok() {}
                });
            }
        });
        let client = reqwest::Client::new();
        let mut short = client
            .get(format!("http://{at}/short"))
            .send()
            .await
            .unwrap();
        assert_eq!(read_capped(&mut short, 1000).await.unwrap().len(), 1000);
        let mut endless = client
            .get(format!("http://{at}/endless"))
            .send()
            .await
            .unwrap();
        let read = tokio::time::timeout(Duration::from_secs(5), read_capped(&mut endless, 100_000));
        assert!(matches!(read.await.unwrap(), Err(Unread::TooLarge)));
    }

    #[tokio::test]
    async fn only_answers_long_out_of_date_are_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::start(dir.path()).await.unwrap();
        for (key, expires) in [
            ("fresh", now() + DAY),
            ("stale", now() - DAY),
            ("old", now() - KEEP_STALE - DAY),
        ] {
            sqlx::query("INSERT INTO outside_cache (source, key, body, fetched_at, expires_at) VALUES ('scryfall', ?, '{}', 1, ?)")
                .bind(key)
                .bind(expires)
                .execute(&state.db)
                .await
                .unwrap();
        }
        state.outside.tidy().await;
        let left: Vec<String> = sqlx::query_scalar("SELECT key FROM outside_cache ORDER BY key")
            .fetch_all(&state.db)
            .await
            .unwrap();
        assert_eq!(left, ["fresh", "stale"]);
    }

    #[test]
    fn every_source_has_its_own_slot() {
        let mut seen = HashSet::new();
        for s in Source::ALL {
            assert!(seen.insert(s.index()), "{s:?} shares a slot");
            assert!(s.index() < Source::ALL.len());
        }
    }

    #[test]
    fn retry_after_reads_seconds_only() {
        let mut h = header::HeaderMap::new();
        h.insert(header::RETRY_AFTER, "30".parse().unwrap());
        assert_eq!(retry_after(&h), Some(30));
        h.insert(
            header::RETRY_AFTER,
            "Wed, 21 Oct 2015 07:28:00 GMT".parse().unwrap(),
        );
        assert_eq!(retry_after(&h), None);
    }

    #[test]
    fn the_same_request_has_the_same_key() {
        let a = Request::post(
            Source::Scryfall,
            "https://x/y",
            serde_json::json!({"a": 1}),
            Duration::ZERO,
        );
        let b = Request::post(
            Source::Scryfall,
            "https://x/y",
            serde_json::json!({"a": 1}),
            Duration::ZERO,
        );
        let c = Request::post(
            Source::Scryfall,
            "https://x/y",
            serde_json::json!({"a": 2}),
            Duration::ZERO,
        );
        assert_eq!(a.cache_key(), b.cache_key());
        assert_ne!(a.cache_key(), c.cache_key());
    }
}
