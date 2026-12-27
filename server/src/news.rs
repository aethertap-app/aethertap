//! Magic news on Home: the feeds the admin keeps, the stories they bring, and their pictures.
//! Nothing is read on a timer: when someone opens Home, the stories kept answer at once, and a
//! feed last tried over half an hour ago is read behind the answer, each feed by one reader only
//! however many people open Home. Every address a feed, a picture or a redirect leads to must be
//! a public one: nothing here asks Aethertap's own network.
use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::identity::user_agent;
use crate::images;
use crate::outside::{Unread, read_capped};
use crate::story;
use crate::time::now;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashSet;
use std::fmt;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How long a feed waits between two tries: a broken feed is tried once in half an hour, not on
/// every visit.
const DUE: i64 = 30 * 60;
/// Feeds the admin may keep.
const MAX_FEEDS: i64 = 30;
/// The newest stories kept of a feed; the older ones and their pictures go.
const KEEP: i64 = 40;
/// The stories one ask for.
const STORIES: i64 = 60;
/// The newest stories of each feed that are always in the ask, beside the newest of all, so
/// a quiet outlet's button never runs dry beside a busy one.
const PER_FEED: i64 = 12;
/// A feed read is cut off here, whole.
const FEED_TIMEOUT: Duration = Duration::from_secs(20);
/// A feed body is counted while it streams in, and cut off here. Content-Length is never trusted.
const FEED_CAP: usize = 8 * 1024 * 1024;
/// A picture is counted while it streams in, and cut off here.
const PIC_CAP: usize = 15 * 1024 * 1024;
/// A picture fetch is cut off here.
const PIC_TIMEOUT: Duration = Duration::from_secs(20);
/// Picture fetches run this many at a time, however many asks come at once.
const PIC_FETCHES: usize = 8;
/// The excerpt's longest length, in characters.
const EXCERPT: usize = 240;
/// A body with this many characters of text or more is full; a line or two is not.
const FULL_TEXT: usize = 400;
/// A feed's name is at most this many characters.
const NAME_MAX: usize = 60;
/// The refusal every check that leads to an address on Aethertap's own network gives.
pub const NOT_PUBLIC: &str = "This address is on your own network";
/// The refusal of an address that is not a web address, and of what does not give a feed.
const NOT_FEED: &str = "This address does not give a feed";
/// The refusal of an address that answers with a web page instead of a feed.
const WEB_PAGE: &str = "This address gives a web page, not a feed";

/// Whether an address may be asked: not on Aethertap's own network, and not anywhere near it.
/// Loopback, private, link local, unspecified, multicast, broadcast, the shared, benchmarking,
/// protocol assignment and documentation ranges are out, and so are the IPv6 blocks that hold a
/// non public IPv4.
pub fn is_public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => {
            // An IPv4-mapped address is told by the IPv4 inside it.
            v6.to_ipv4_mapped().is_none_or(public_v4) && !held_v6(&v6)
        }
    }
}

fn public_v4(v4: Ipv4Addr) -> bool {
    !v4.is_loopback()
        && !v4.is_private()
        && !v4.is_link_local()
        && !v4.is_broadcast()
        && !v4.is_multicast()
        && !v4.is_unspecified()
        && !within(v4, [100, 64, 0, 0], 10) // shared address space
        && !within(v4, [192, 0, 0, 0], 24) // IETF protocol assignments
        && !within(v4, [198, 18, 0, 0], 15) // benchmarking
        && !within(v4, [240, 0, 0, 0], 4) // reserved, the broadcast address among them
        && !within(v4, [192, 0, 2, 0], 24) // documentation
        && !within(v4, [198, 51, 100, 0], 24)
        && !within(v4, [203, 0, 113, 0], 24)
}

/// Whether an address falls in the range `net` of its `bits` leading bits.
fn within(v4: Ipv4Addr, net: [u8; 4], bits: u8) -> bool {
    let octets = v4.octets();
    let whole = usize::from(bits / 8);
    if octets[..whole] != net[..whole] {
        return false;
    }
    let rest = bits % 8;
    if rest == 0 {
        return true;
    }
    let mask = 0xFFu8 << (8 - rest);
    (octets[whole] & mask) == (net[whole] & mask)
}

/// Whether an IPv6 address is out because of its own shape: loopback, unspecified, multicast,
/// unique local `fc00::/7`, link local `fe80::/10`, NAT64 `64:ff9b::/96`, the documentation
/// range, 6to4 holding a non public IPv4, and the deprecated IPv4-compatible form.
fn held_v6(v6: &std::net::Ipv6Addr) -> bool {
    let segs = v6.segments();
    v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || (segs[0] & 0xFE00) == 0xFC00
        || (segs[0] & 0xFFC0) == 0xFE80
        || (segs[0] == 0x0064 && segs[1] == 0xFF9B && segs[2..6].iter().all(|s| *s == 0))
        || (segs[0] == 0x2001 && segs[1] == 0x0DB8)
        || (segs[0] == 0x2002 && !public_v4(from_seg(&segs, 1, 2)))
        || (segs[..6].iter().all(|s| *s == 0) && !public_v4(from_seg(&segs, 6, 7)))
}

/// The IPv4 held by two groups of an IPv6 address.
fn from_seg(segs: &[u16; 8], a: usize, b: usize) -> Ipv4Addr {
    Ipv4Addr::new(
        (segs[a] >> 8) as u8,
        segs[a].to_le_bytes()[0],
        (segs[b] >> 8) as u8,
        segs[b].to_le_bytes()[0],
    )
}

/// The news client and its address rule, kept in `AppState`. `start` always builds it with the
/// public rule; a test may build one with a permissive rule instead, and nothing else changes.
#[derive(Clone)]
pub struct News {
    client: reqwest::Client,
    allowed: fn(IpAddr) -> bool,
    /// The feeds being read right now, so however many open Home, each feed is read once.
    reading: Arc<Mutex<HashSet<i64>>>,
    /// Picture fetches run at most this many at a time, from any ask.
    pics: Arc<tokio::sync::Semaphore>,
}

impl News {
    /// The news client under the given address rule: no proxy, a resolver that drops every
    /// address that is not allowed, and redirects told here, at most five of them.
    pub fn new(allowed: fn(IpAddr) -> bool) -> AppResult<Self> {
        let client = reqwest::Client::builder()
            .user_agent(user_agent())
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                redirect_policy(attempt, allowed)
            }))
            .dns_resolver(AddressRule { allowed })
            .build()
            .map_err(|e| AppError::Internal(e.to_string()))?;
        Ok(Self {
            client,
            allowed,
            reading: Arc::new(Mutex::new(HashSet::new())),
            pics: Arc::new(tokio::sync::Semaphore::new(PIC_FETCHES)),
        })
    }

    /// The news client under the public rule, as `start` builds it.
    pub fn start() -> AppResult<Self> {
        Self::new(is_public_address)
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    /// Claims a feed for reading; false when it is being read already.
    pub fn claim(&self, feed: i64) -> bool {
        self.reading
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(feed)
    }

    /// Lets a feed go, so the next visit may read it again when it is due.
    pub fn release(&self, feed: i64) {
        self.reading
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&feed);
    }

    /// Whether a read runs, however it began.
    pub fn running(&self) -> bool {
        !self
            .reading
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .is_empty()
    }
}

/// The refusal an address on Aethertap's own network gives, as an error a reqwest call carries.
#[derive(Debug)]
struct NotPublic;

impl fmt::Display for NotPublic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(NOT_PUBLIC)
    }
}

impl std::error::Error for NotPublic {}

/// The resolver that drops every address the rule does not allow, and fails when none is left.
struct AddressRule {
    allowed: fn(IpAddr) -> bool,
}

impl reqwest::dns::Resolve for AddressRule {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let allowed = self.allowed;
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let all: Vec<std::net::SocketAddr> =
                match tokio::net::lookup_host((host.as_str(), 0u16)).await {
                    Ok(iter) => iter.collect(),
                    Err(_) => Vec::new(),
                };
            let public: Vec<std::net::SocketAddr> =
                all.iter().copied().filter(|a| (allowed)(a.ip())).collect();
            if public.is_empty() {
                let err: Box<dyn std::error::Error + Send + Sync> = if all.is_empty() {
                    "This address could not be resolved".into()
                } else {
                    Box::new(NotPublic)
                };
                return Err(err);
            }
            let addrs: reqwest::dns::Addrs = Box::new(public.into_iter());
            Ok(addrs)
        })
    }
}

/// The words a feed that kept moving is refused with.
const MOVED: &str = "This feed moved too many times";

/// The redirect policy: at most five jumps, and every one must lead somewhere http or https,
/// with no user or password in it, and a literal address must be public. A name goes through the
/// resolver, which drops what is not allowed; a literal never reaches it, so it is told here.
fn redirect_policy(
    attempt: reqwest::redirect::Attempt<'_>,
    allowed: fn(IpAddr) -> bool,
) -> reqwest::redirect::Action {
    if attempt.previous().len() > 5 {
        return attempt.error(MOVED);
    }
    let url = attempt.url();
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return attempt.error(NOT_FEED);
    }
    if let Some(host) = url.host_str()
        && let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>()
        && !(allowed)(ip)
    {
        return attempt.error(NotPublic);
    }
    attempt.follow()
}

/// The address check every fetch starts with: http or https, no user or password in it, and a
/// literal host public under the rule this News carries.
fn check_url(news: &News, raw: &str) -> AppResult<reqwest::Url> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| AppError::bad(NOT_FEED))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(AppError::bad(NOT_FEED));
    }
    if let Some(host) = url.host_str()
        // An IPv6 host comes back in brackets; a literal is told by the address inside.
        && let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>()
        && !(news.allowed)(ip)
    {
        return Err(AppError::bad(NOT_PUBLIC));
    }
    Ok(url)
}

/// A `reqwest` failure as an `AppError`, in the words the admin reads: an address on the own
/// network is named as such, a feed that kept moving is named as such, and any other failure is
/// an address that could not be reached, without the address in it. The refusals travel as the
/// source of the failure, so the chain is walked by hand.
fn map_reqwest(e: &reqwest::Error) -> AppError {
    let mut source = std::error::Error::source(e);
    while let Some(current) = source {
        if current.is::<NotPublic>() || current.to_string().contains(NOT_PUBLIC) {
            return AppError::bad(NOT_PUBLIC);
        }
        if current.to_string().contains(MOVED) {
            return AppError::bad(MOVED);
        }
        source = current.source();
    }
    AppError::bad("This address could not be reached")
}

/// The picture kinds kept, told by their first bytes; an SVG is never one of them.
const PICTURE_TYPES: [&str; 5] = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/avif",
];

/// Fetches an address with the news client: the body is counted while it streams in, never
/// trusted from Content-Length, and cut off whole at the cap or the timeout.
async fn fetch_bytes(
    news: &News,
    url: &str,
    cap: usize,
    timeout: Duration,
) -> AppResult<(Vec<u8>, Option<String>)> {
    tokio::time::timeout(timeout, async {
        let mut response = news
            .client()
            .get(url)
            .send()
            .await
            .map_err(|e| map_reqwest(&e))?;
        let status = response.status();
        if !status.is_success() {
            return Err(AppError::bad(format!(
                "This address answered {}",
                status.as_u16()
            )));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let bytes = read_capped(&mut response, cap).await.map_err(|e| match e {
            Unread::TooLarge => AppError::bad("This feed is too large"),
            Unread::Failed(e) => map_reqwest(&e),
        })?;
        Ok((bytes, content_type))
    })
    .await
    .map_err(|_| AppError::bad("This address took too long to answer"))?
}

/// Whether the answer is a web page rather than a feed: by its content type, or by what its
/// first bytes say.
fn looks_html(content_type: Option<&str>, bytes: &[u8]) -> bool {
    if content_type.is_some_and(|t| t.to_ascii_lowercase().contains("html")) {
        return true;
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
    let head = head.trim_start();
    head.starts_with("<!doctype html") || head.starts_with("<html")
}

/// A story as the feed gives it, before its markdown and its pictures.
struct Raw {
    guid: String,
    title: String,
    author: Option<String>,
    url: reqwest::Url,
    published_at: i64,
    /// False when the feed gave no usable date: no date, or one in the future. The first time a
    /// story was read stays its own then, at every read after.
    dated: bool,
    body: String,
    /// The feed's own summary, for the excerpt when it has one.
    summary: Option<String>,
    satire: bool,
    media: Option<String>,
}

/// A story as it is stored: its markdown, its plain excerpt, and the pictures it carries.
struct Stored {
    guid: String,
    title: String,
    author: Option<String>,
    url: String,
    published_at: i64,
    dated: bool,
    body: String,
    excerpt: String,
    full: bool,
    satire: bool,
    /// The key of the story's picture, when one was fetched.
    picture: Option<String>,
    /// Every picture this story carries, key and address, for `story_pictures`.
    pics: Vec<(String, String)>,
}

/// What a read brought: the feed's name and its stories, markdown and pictures included.
struct Gathered {
    name: String,
    stories: Vec<Stored>,
}

/// Reads one feed whole: its answer is fetched with the cap and the timeout, parsed, and every
/// story turned into markdown with its pictures fetched and kept. A story whose HTML is too
/// large or too deep is kept without a body.
async fn gather(state: &AppState, raw_url: &str) -> AppResult<Gathered> {
    let url = check_url(&state.news, raw_url)?;
    let (bytes, content_type) =
        fetch_bytes(&state.news, url.as_str(), FEED_CAP, FEED_TIMEOUT).await?;
    // The parse, the sorting, the cutting to the newest, and every conversion are CPU work:
    // one blocking task carries them all.
    tokio::task::spawn_blocking(move || gathered(&bytes, content_type.as_deref(), &url))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// A feed's bytes into its name and its stories, markdown and pictures included: the entries
/// newest first, only the newest `KEEP` of them converted, and a story too large or too deep to
/// convert kept without a body.
fn gathered(bytes: &[u8], content_type: Option<&str>, url: &reqwest::Url) -> AppResult<Gathered> {
    // A story without an id of its own is known by its link alone: the library would fill a
    // missing id from the link and the title together, and an outlet fixing a typo in a title
    // would make the story appear twice.
    let feed = feed_rs::parser::Builder::new()
        .id_generator(|links, _title, _uri| {
            story_link(links).map_or_else(String::new, |u| u.as_str().to_owned())
        })
        .build()
        .parse(bytes)
        .map_err(|_| {
            if looks_html(content_type, bytes) {
                AppError::bad(WEB_PAGE)
            } else {
                AppError::bad(NOT_FEED)
            }
        })?;
    let (name, mut raws) = harvest(&feed, url, now());
    // Newest first, and only the newest KEEP are worth converting.
    raws.sort_by_key(|a| std::cmp::Reverse(a.published_at));
    raws.truncate(usize::try_from(KEEP).unwrap_or(usize::MAX));
    let stories = raws.into_iter().map(stored_of).collect();
    Ok(Gathered { name, stories })
}

/// One entry into what is stored: the markdown, the picture the story leads with, the excerpt,
/// and every picture's key and address, fetched only when one is looked at.
fn stored_of(raw: Raw) -> Stored {
    let converted =
        story::convert(&raw.body, &raw.url, raw.media.as_deref()).unwrap_or_else(|_| {
            story::Converted {
                text: String::new(),
                pictures: Vec::new(),
                pick: Vec::new(),
            }
        });
    // The story's picture is simply the first it may use; when that picture leads the body, the
    // window shows it on top, so it is left out of the body.
    let picture = converted.pick.first().map(|url| story::picture_key(url));
    let body = match &picture {
        Some(key) => story::drop_first_picture(&converted.text, key),
        None => converted.text.clone(),
    };
    let body = story::cut_wordpress_paragraph(&body);
    let plain = story::plain(&body);
    let full = plain.chars().count() >= FULL_TEXT
        || story::has_block(&body, "deck")
        || story::has_block(&body, "cards");
    // The excerpt: the feed's own summary through the same road when there is one, else the
    // body's text; either way the WordPress tail is cut and the rest cut at a word.
    let excerpt = match raw.summary.as_deref() {
        Some(summary) => {
            let text = match story::convert(summary, &raw.url, None) {
                Ok(c) => story::cut_wordpress_sentence(&story::plain(&c.text)),
                Err(_) => String::new(),
            };
            if text.trim().is_empty() {
                story::cut_wordpress_sentence(&plain)
            } else {
                text
            }
        }
        None => story::cut_wordpress_sentence(&plain),
    };
    Stored {
        guid: raw.guid,
        title: raw.title,
        author: raw.author,
        url: raw.url.as_str().to_owned(),
        published_at: raw.published_at,
        dated: raw.dated,
        body,
        excerpt: excerpt_of(&excerpt),
        full,
        satire: raw.satire,
        picture,
        pics: converted
            .pictures
            .iter()
            .map(|url| (story::picture_key(url), url.clone()))
            .collect(),
    }
}

/// The feed's name: its title as plain text, at most 60 characters, the host when it has
/// none; and its stories, the ones told by a title and a link to their page.
fn harvest(feed: &feed_rs::model::Feed, url: &reqwest::Url, at: i64) -> (String, Vec<Raw>) {
    let name = feed
        .title
        .as_ref()
        .map(|t| plain_wording(&t.content, url))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| url.host_str().unwrap_or("").to_owned());
    let name = name.chars().take(NAME_MAX).collect::<String>();
    let stories = feed
        .entries
        .iter()
        .filter_map(|entry| raw_of(entry, url, at))
        .collect();
    (name, stories)
}

/// Words a feed can write as HTML or with entities the library leaves alone: the title and
/// the feed's name take the same road as a story's summary. When the conversion refuses, the
/// words stay as the feed wrote them.
fn plain_wording(raw: &str, url: &reqwest::Url) -> String {
    story::convert(raw, url, None).map_or_else(|_| raw.trim().to_owned(), |c| story::plain(&c.text))
}

/// A link's address as a web address, or none.
fn page(l: &feed_rs::model::Link) -> Option<reqwest::Url> {
    reqwest::Url::parse(l.href.as_str())
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))
}

/// Whether a link is no comments feed, by its target or by a comments `rel`.
fn not_comments(l: &feed_rs::model::Link) -> bool {
    l.target.is_none()
        && !l.rel.as_deref().is_some_and(|r| {
            r.eq_ignore_ascii_case("comments") || r.eq_ignore_ascii_case("replies")
        })
}

/// The story's own page among its links: never a comments link, and the page itself -- the
/// one with no `rel`, or `rel="alternate"` -- when there is one, and any other the feed gave
/// otherwise. Blogger lists the comments feed first, so the order of the file alone cannot be
/// trusted.
fn story_link(links: &[feed_rs::model::Link]) -> Option<reqwest::Url> {
    links
        .iter()
        .filter(|l| not_comments(l))
        .find(|l| {
            l.rel
                .as_deref()
                .is_none_or(|r| r.eq_ignore_ascii_case("alternate"))
        })
        .and_then(page)
        .or_else(|| links.iter().filter(|l| not_comments(l)).find_map(page))
}

/// One entry as a story, or none when it has no title or no link to its page. No date is the
/// time first read; a date in the future counts as now.
fn raw_of(entry: &feed_rs::model::Entry, feed_url: &reqwest::Url, at: i64) -> Option<Raw> {
    // The title as the feed wrote it can hold HTML or an entity; it takes the same road as
    // the story's summary.
    let title = entry
        .title
        .as_ref()
        .map(|t| plain_wording(&t.content, feed_url))?;
    if title.is_empty() {
        return None;
    }
    let url = story_link(&entry.links)?;
    let guid = if entry.id.is_empty() {
        url.as_str().to_owned()
    } else {
        entry.id.clone()
    };
    // No date is the time first read; a date in the future counts as now. Either way the feed
    // gave no usable date, and the first time a story was read stays its own after.
    let given = entry
        .published
        .as_ref()
        .or(entry.updated.as_ref())
        .map(|d| d.timestamp().as_second());
    let (published_at, dated) = match given {
        Some(t) if t <= at => (t, true),
        _ => (at, false),
    };
    let author = entry
        .authors
        .first()
        .and_then(|p| p.name.clone().or_else(|| p.email.clone()))
        .map(|a| a.trim().to_owned())
        .filter(|a| !a.is_empty());
    let satire = entry.categories.iter().any(|c| {
        c.term.eq_ignore_ascii_case("satire")
            || c.label
                .as_deref()
                .is_some_and(|l| l.eq_ignore_ascii_case("satire"))
    });
    // The fullest of the content and the description.
    let content = entry
        .content
        .as_ref()
        .and_then(|c| c.body.as_deref())
        .unwrap_or("");
    let description = entry.summary.as_ref().map_or("", |s| s.content.as_str());
    let body = if description.chars().count() > content.chars().count() {
        description.to_owned()
    } else {
        content.to_owned()
    };
    let summary = entry
        .summary
        .as_ref()
        .map(|s| s.content.clone())
        .filter(|s| !s.trim().is_empty());
    Some(Raw {
        guid,
        title,
        author,
        url,
        published_at,
        dated,
        body,
        summary,
        satire,
        media: media_picture(entry),
    })
}

/// The item's own picture: a media thumbnail, a media content image, or the content's source
/// when that is an image.
fn media_picture(entry: &feed_rs::model::Entry) -> Option<String> {
    for object in &entry.media {
        if let Some(thumbnail) = object.thumbnails.first() {
            return Some(thumbnail.image.uri.clone());
        }
        for content in &object.content {
            if content
                .content_type
                .as_ref()
                .is_some_and(|t| t.as_str().starts_with("image/"))
                && let Some(url) = &content.url
            {
                return Some(url.as_str().to_owned());
            }
        }
    }
    let src = entry.content.as_ref()?.src.as_ref()?;
    src.media_type
        .as_deref()
        .is_some_and(|t| t.starts_with("image/"))
        .then(|| src.href.clone())
}

/// Fetches one picture and keeps it under `img/news/` by the key of its address. At most
/// `PIC_FETCHES` of these run at a time, however many asks come; two asks for the same picture
/// at once are harmless, each write taking its own temp name before it renames onto the file.
/// Anything that is not one of the five kept kinds, told by its first bytes, is refused.
async fn keep_picture(news: &News, dir: &std::path::Path, url: &str) -> AppResult<Vec<u8>> {
    let _permit = news
        .pics
        .acquire()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let parsed = check_url(news, url)?;
    let (bytes, _) = fetch_bytes(news, parsed.as_str(), PIC_CAP, PIC_TIMEOUT).await?;
    if !PICTURE_TYPES.contains(&images::sniff(&bytes)) {
        return Err(AppError::bad("This picture is not one of the kept kinds"));
    }
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // The key is the hex SHA-256 of the address, the very name `cache_path` gives.
    let file = images::cache_path(dir, parsed.as_str());
    let partial = images::partial_path(&file);
    tokio::fs::write(&partial, &bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::fs::rename(&partial, &file)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(bytes)
}

/// The excerpt: at most 240 characters of the plain text, cut at a word.
fn excerpt_of(plain: &str) -> String {
    let mut out: String = plain.chars().take(EXCERPT).collect();
    if plain.chars().count() > EXCERPT
        && let Some(k) = out.rfind(char::is_whitespace)
    {
        out.truncate(k);
    }
    out
}

/// Writes a read into the database in one transaction: the feed when it is new, the stories by
/// (feed, guid), the pictures, and the pruning. The newest 40 stories of a feed stay; the older
/// ones go, with the picture files nothing else names. A story seen again updates in place and
/// keeps its id. A failed read never comes here: the caller stores the reason and the time of
/// the try, and the old stories stay.
async fn store(
    state: &AppState,
    feed_id: Option<i64>,
    url: &str,
    gathered: Gathered,
) -> AppResult<i64> {
    let mut tx = state.db.begin().await?;
    let feed_id = match feed_id {
        Some(id) => {
            // The feed may have gone while this read ran, and a new one may have taken its
            // number: the stories are the old feed's, so they stop here rather than land
            // under the new one.
            let kept = sqlx::query_scalar!(r#"SELECT url FROM feeds WHERE id = ? LIMIT 1"#, id)
                .fetch_optional(&mut *tx)
                .await?;
            if kept.as_deref() != Some(url) {
                return Err(AppError::bad("This feed is no longer in the list"));
            }
            id
        }
        // A feed just added has just been read: its times are set with it.
        None => sqlx::query_scalar!(
            r#"INSERT INTO feeds (name, url, enabled, added_at, read_at, tried_at)
               VALUES (?, ?, 1, ?, ?, ?) RETURNING id AS "id!""#,
            gathered.name,
            url,
            now(),
            now(),
            now()
        )
        .fetch_one(&mut *tx)
        .await
        .map_err(dup_url)?,
    };
    let mut gone: Vec<String> = Vec::new();
    // Oldest first, so the newest story of a feed without dates gets the highest number:
    // Home and the pruning tell the stories of one time apart by their number.
    for s in gathered.stories.iter().rev() {
        store_story(&mut tx, feed_id, s, &mut gone).await?;
    }
    // The older stories past the newest 40 go, with the picture files nothing else names.
    let old = sqlx::query!(
        "SELECT id FROM stories WHERE feed_id = ? ORDER BY published_at DESC, id DESC LIMIT -1 OFFSET ?",
        feed_id,
        KEEP
    )
    .fetch_all(&mut *tx)
    .await?;
    for row in &old {
        let orphans = sqlx::query!(
            "SELECT key FROM story_pictures WHERE story_id = ? AND key NOT IN (SELECT key FROM story_pictures WHERE story_id <> ?)",
            row.id,
            row.id
        )
        .fetch_all(&mut *tx)
        .await?;
        sqlx::query!("DELETE FROM stories WHERE id = ?", row.id)
            .execute(&mut *tx)
            .await?;
        gone.extend(orphans.into_iter().map(|r| r.key));
    }
    tx.commit().await?;
    drop_files(state, &gone).await;
    Ok(feed_id)
}

/// Writes one story by (feed, guid), keeping its id when it is seen again, with the pictures it
/// carries; the pictures it no longer carries go into `gone` for their files.
async fn store_story(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    feed_id: i64,
    s: &Stored,
    gone: &mut Vec<String>,
) -> AppResult<()> {
    // Up to 0.0.2 a story without an id of its own was kept under a made one, at most 32 hex
    // digits: it takes its link as its id here, or it would be stored a second time.
    if s.guid == s.url {
        sqlx::query!(
            "UPDATE OR IGNORE stories SET guid = url
             WHERE feed_id = ? AND url = ? AND length(guid) <= 32 AND guid NOT GLOB '*[^0-9a-f]*'",
            feed_id,
            s.url
        )
        .execute(&mut **tx)
        .await?;
    }
    let id: i64 = sqlx::query_scalar!(
        r#"INSERT INTO stories (feed_id, guid, title, author, url, published_at, body, excerpt, picture, full, satire)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (feed_id, guid) DO UPDATE SET
             title = excluded.title, author = excluded.author, url = excluded.url,
             published_at = CASE WHEN ? = 1 THEN stories.published_at ELSE excluded.published_at END,
             body = excluded.body, excerpt = excluded.excerpt,
             picture = excluded.picture, full = excluded.full, satire = excluded.satire
           RETURNING id AS "id!""#,
        feed_id,
        s.guid,
        s.title,
        s.author,
        s.url,
        s.published_at,
        s.body,
        s.excerpt,
        s.picture,
        s.full,
        s.satire,
        // No usable date from the feed: the first time this story was read stays its own.
        i64::from(!s.dated),
    )
    .fetch_one(&mut **tx)
    .await?;
    let current: Vec<String> = s.pics.iter().map(|(key, _)| key.clone()).collect();
    for (key, address) in &s.pics {
        sqlx::query!(
            "INSERT OR IGNORE INTO story_pictures (story_id, key, url) VALUES (?, ?, ?)",
            id,
            key,
            address
        )
        .execute(&mut **tx)
        .await?;
    }
    // Pictures this story no longer carries go with it, and their files when nothing
    // else names them.
    let kept = sqlx::query!("SELECT key FROM story_pictures WHERE story_id = ?", id)
        .fetch_all(&mut **tx)
        .await?;
    for row in kept {
        if current.contains(&row.key) {
            continue;
        }
        sqlx::query!(
            "DELETE FROM story_pictures WHERE story_id = ? AND key = ?",
            id,
            row.key
        )
        .execute(&mut **tx)
        .await?;
        let left = sqlx::query_scalar!(
            r#"SELECT key FROM story_pictures WHERE key = ? LIMIT 1"#,
            &row.key
        )
        .fetch_optional(&mut **tx)
        .await?;
        if left.is_none() {
            gone.push(row.key);
        }
    }
    Ok(())
}

/// A feed already in the list is refused, and nothing is added.
fn dup_url(e: sqlx::Error) -> AppError {
    match &e {
        sqlx::Error::Database(d) if d.is_unique_violation() => {
            AppError::bad("That feed is already in the list")
        }
        _ => AppError::from(e),
    }
}

/// Deletes the picture files no row names any more.
async fn drop_files(state: &AppState, keys: &[String]) {
    let dir = state.data.join("img").join("news");
    for key in keys {
        let left = sqlx::query_scalar!(
            r#"SELECT key FROM story_pictures WHERE key = ? LIMIT 1"#,
            key
        )
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
        if left.is_some() {
            continue;
        }
        if let Err(e) = tokio::fs::remove_file(dir.join(key)).await
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("news picture {}: {e}", dir.join(key).display());
        }
    }
}

/// Lets a feed go when the read ends, whatever it ended by: a panic included, the guard going
/// with the task.
struct Release<'a>(&'a AppState, i64);

impl Drop for Release<'_> {
    fn drop(&mut self) {
        self.0.news.release(self.1);
    }
}

/// Reads one feed behind an answer: one reader only, claimed here and let go at the end. A good
/// read sets the times and clears the reason; a failed one keeps the old stories and stores a
/// short plain reason, so a broken feed is tried once in half an hour, not on every visit.
fn spawn_read(state: &AppState, feed: i64, url: &str) {
    let state = state.clone();
    let url = url.to_owned();
    tokio::spawn(async move {
        let _release = Release(&state, feed);
        let result = async {
            let gathered = gather(&state, &url).await?;
            store(&state, Some(feed), &url, gathered).await?;
            sqlx::query!(
                "UPDATE feeds SET read_at = ?, tried_at = ?, error = NULL WHERE id = ? AND url = ?",
                now(),
                now(),
                feed,
                url.as_str()
            )
            .execute(&state.db)
            .await?;
            Ok::<(), AppError>(())
        }
        .await;
        if let Err(e) = result {
            let reason = reason_of(&e);
            tracing::warn!("news feed {feed}: {reason}");
            if let Err(e) = sqlx::query!(
                "UPDATE feeds SET tried_at = ?, error = ? WHERE id = ? AND url = ?",
                now(),
                reason,
                feed,
                url.as_str()
            )
            .execute(&state.db)
            .await
            {
                tracing::warn!("news feed {feed}: the failure was not stored: {e}");
            }
        }
        // The guard lets the feed go here, and at any panic on the way.
    });
}

/// The short plain reason a failed read stores.
fn reason_of(e: &AppError) -> String {
    let text = match e {
        AppError::BadRequest(m) => m.clone(),
        AppError::Outside { detail, .. } => detail.clone(),
        other => other.to_string(),
    };
    text.trim().chars().take(200).collect()
}

/// A feed as it is kept and answered.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Feed {
    id: i64,
    name: String,
    url: String,
    enabled: bool,
    /// How many stories it keeps.
    stories: i64,
    /// False when none of its stories is full.
    full: bool,
    /// The newest successful read.
    read_at: Option<i64>,
    /// Why the last read failed, in short plain words; a good read clears it.
    error: Option<String>,
}

/// The address a feed is added with.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewFeed {
    url: String,
}

/// Turning a feed on or off.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedEnabled {
    enabled: bool,
}

/// A feed by name, for the news answer.
#[derive(Serialize, utoipa::ToSchema)]
pub struct FeedRef {
    id: i64,
    name: String,
}

/// A story as the news lists it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct StorySummary {
    id: i64,
    feed_id: i64,
    /// The feed's name.
    feed: String,
    title: String,
    author: Option<String>,
    published_at: i64,
    /// Plain text, at most 240 characters, cut at a word.
    excerpt: String,
    /// The `/img/news/<key>` address, when the story has a picture.
    picture: Option<String>,
    satire: bool,
}

/// One story, whole.
#[derive(Serialize, utoipa::ToSchema)]
pub struct StoryDetail {
    id: i64,
    feed_id: i64,
    feed: String,
    title: String,
    author: Option<String>,
    published_at: i64,
    excerpt: String,
    picture: Option<String>,
    satire: bool,
    /// The story's own page.
    url: String,
    /// The body as markdown; the outlet's HTML never reaches the browser.
    body: String,
    /// False when the feed sends only a line or two.
    full: bool,
}

/// What Home answers at once: the stories kept, and where the reads stand.
#[derive(Serialize, utoipa::ToSchema)]
pub struct NewsAnswer {
    /// The feeds that are on, by name.
    feeds: Vec<FeedRef>,
    /// Their stories, newest first: the newest 60 of all of them, and the newest 12 of each.
    stories: Vec<StorySummary>,
    /// The newest successful read.
    read_at: Option<i64>,
    /// True when a read runs or was just started by this ask.
    reading: bool,
    /// The names of the feeds that are on and whose last read failed; the failure's text is
    /// never given here.
    failed: Vec<String>,
}

/// A feed as the queries see it, with what it keeps.
#[derive(sqlx::FromRow)]
struct FeedRow {
    id: i64,
    name: String,
    url: String,
    enabled: bool,
    tried_at: Option<i64>,
    story_count: i64,
    full_max: Option<i64>,
    read_at: Option<i64>,
    error: Option<String>,
}

/// A story as the news lists it, from the queries.
#[derive(sqlx::FromRow)]
struct StoryRow {
    id: i64,
    feed_id: i64,
    feed: String,
    title: String,
    author: Option<String>,
    published_at: i64,
    excerpt: String,
    picture: Option<String>,
    satire: bool,
}

/// One story whole, from the queries.
#[derive(sqlx::FromRow)]
struct DetailRow {
    id: i64,
    feed_id: i64,
    feed: String,
    title: String,
    author: Option<String>,
    published_at: i64,
    excerpt: String,
    picture: Option<String>,
    satire: bool,
    url: String,
    body: String,
    full: bool,
}

/// The feeds in the order added, as the queries see them: the one place they are read.
async fn feed_rows(db: &SqlitePool) -> AppResult<Vec<FeedRow>> {
    let rows = sqlx::query_as!(
        FeedRow,
        r#"SELECT f.id AS "id!", f.name, f.url, f.enabled AS "enabled: bool",
              f.tried_at,
              (SELECT COUNT(*) FROM stories s WHERE s.feed_id = f.id) AS "story_count: i64",
              (SELECT MAX(s.full) FROM stories s WHERE s.feed_id = f.id) AS "full_max",
              f.read_at, f.error
              FROM feeds f ORDER BY f.id"#
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}

/// The feeds in the order added, with what each keeps.
async fn all_feeds(db: &SqlitePool) -> AppResult<Vec<Feed>> {
    Ok(feed_rows(db)
        .await?
        .into_iter()
        .map(|f| Feed {
            id: f.id,
            name: f.name,
            url: f.url,
            enabled: f.enabled,
            stories: f.story_count,
            full: f.full_max.is_some_and(|m| m != 0),
            read_at: f.read_at,
            error: f.error,
        })
        .collect())
}

/// One feed by id, or `NotFound`.
async fn feed_of(db: &SqlitePool, id: i64) -> AppResult<Feed> {
    all_feeds(db)
        .await?
        .into_iter()
        .find(|f| f.id == id)
        .ok_or(AppError::NotFound)
}

/// The news: the stories kept answer at once, and a feed last tried over half an hour ago is
/// read behind the answer, each by one reader only however many people open Home.
#[utoipa::path(get, path = "/api/news", responses((status = OK, body = NewsAnswer)))]
pub async fn home(
    State(state): State<AppState>,
    axum::Extension(_session): axum::Extension<Session>,
) -> AppResult<Json<NewsAnswer>> {
    let feeds = feed_rows(&state.db).await?;
    let on: Vec<&FeedRow> = feeds.iter().filter(|f| f.enabled).collect();
    let at = now();
    let mut started = false;
    for f in &on {
        if f.tried_at.is_none_or(|t| t < at - DUE) && state.news.claim(f.id) {
            spawn_read(&state, f.id, &f.url);
            started = true;
        }
    }
    // A read runs, or this ask just started one.
    let reading = started || state.news.running();
    // The newest STORIES of all the feeds on, and the newest PER_FEED of each of them, so a
    // quiet outlet's button never runs dry beside a busy one.
    let stories = sqlx::query_as!(
        StoryRow,
        r#"SELECT s.id AS "id!", s.feed_id AS "feed_id!", f.name AS feed, s.title, s.author,
                  s.published_at, s.excerpt, s.picture, s.satire AS "satire: bool"
           FROM stories s JOIN feeds f ON f.id = s.feed_id
           WHERE f.enabled = 1
             AND (s.id IN (
                     SELECT s2.id
                     FROM stories s2
                     WHERE s2.feed_id IN (SELECT id FROM feeds WHERE enabled = 1)
                     ORDER BY s2.published_at DESC, s2.id DESC
                     LIMIT ?
                 )
                 OR s.id IN (
                     SELECT id FROM (
                         SELECT s3.id AS id,
                                row_number() OVER (PARTITION BY s3.feed_id
                                                   ORDER BY s3.published_at DESC, s3.id DESC) AS rn
                         FROM stories s3
                         WHERE s3.feed_id IN (SELECT id FROM feeds WHERE enabled = 1)
                     )
                     WHERE rn <= ?
                 ))
           ORDER BY s.published_at DESC, s.id DESC"#,
        STORIES,
        PER_FEED
    )
    .fetch_all(&state.db)
    .await?;
    let failed = on
        .iter()
        .filter(|f| f.error.is_some())
        .map(|f| f.name.clone())
        .collect();
    Ok(Json(NewsAnswer {
        feeds: on
            .iter()
            .map(|f| FeedRef {
                id: f.id,
                name: f.name.clone(),
            })
            .collect(),
        stories: stories
            .into_iter()
            .map(|s| StorySummary {
                picture: s.picture.map(|k| format!("/img/news/{k}")),
                id: s.id,
                feed_id: s.feed_id,
                feed: s.feed,
                title: s.title,
                author: s.author,
                published_at: s.published_at,
                excerpt: s.excerpt,
                satire: s.satire,
            })
            .collect(),
        read_at: on.iter().filter_map(|f| f.read_at).max(),
        reading,
        failed,
    }))
}

/// One story whole; 404 for an unknown story or one whose feed is off.
#[utoipa::path(
    get,
    path = "/api/news/{id}",
    params(("id" = i64, Path)),
    responses((status = OK, body = StoryDetail))
)]
pub async fn story(
    State(state): State<AppState>,
    axum::Extension(_session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<StoryDetail>> {
    let row = sqlx::query_as!(
        DetailRow,
        r#"SELECT s.id AS "id!", s.feed_id AS "feed_id!", f.name AS feed, s.title, s.author,
                  s.published_at, s.excerpt, s.picture, s.satire AS "satire: bool",
                  s.url, s.body, s.full AS "full: bool"
           FROM stories s JOIN feeds f ON f.id = s.feed_id
           WHERE s.id = ? AND f.enabled = 1"#,
        id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(Json(StoryDetail {
        picture: row.picture.map(|k| format!("/img/news/{k}")),
        id: row.id,
        feed_id: row.feed_id,
        feed: row.feed,
        title: row.title,
        author: row.author,
        published_at: row.published_at,
        excerpt: row.excerpt,
        satire: row.satire,
        url: row.url,
        body: row.body,
        full: row.full,
    }))
}

/// The feeds the admin keeps, in the order added.
#[utoipa::path(get, path = "/api/feeds", responses((status = OK, body = [Feed])))]
pub async fn list_feeds(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Vec<Feed>>> {
    session.require_admin()?;
    Ok(Json(all_feeds(&state.db).await?))
}

/// Reads an address once and adds it with its stories; its name is the feed's title, trimmed,
/// spaces collapsed, at most 60 characters, the host when it has none. Refused, with nothing
/// added, when the address is already there, is not http or https, cannot be reached, or does
/// not give a feed.
#[utoipa::path(
    post,
    path = "/api/feeds",
    request_body = NewFeed,
    responses((status = OK, body = Feed))
)]
pub async fn add_feed(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<NewFeed>,
) -> AppResult<Json<Feed>> {
    session.require_admin()?;
    let count: i64 = sqlx::query_scalar!(r#"SELECT COUNT(*) AS "n!: i64" FROM feeds"#)
        .fetch_one(&state.db)
        .await?;
    if count >= MAX_FEEDS {
        return Err(AppError::bad("At most 30 feeds"));
    }
    let url = check_url(&state.news, &body.url)?;
    let taken = sqlx::query_scalar!(
        r#"SELECT url FROM feeds WHERE url = ? LIMIT 1"#,
        url.as_str()
    )
    .fetch_optional(&state.db)
    .await?;
    if taken.is_some() {
        return Err(AppError::bad("That feed is already in the list"));
    }
    // Read whole before anything is added: a refusal adds nothing.
    let gathered = gather(&state, url.as_str()).await?;
    let id = store(&state, None, url.as_str(), gathered).await?;
    Ok(Json(feed_of(&state.db, id).await?))
}

/// Turns a feed on or off; turning one on makes it due at once.
#[utoipa::path(
    patch,
    path = "/api/feeds/{id}",
    params(("id" = i64, Path)),
    request_body = FeedEnabled,
    responses((status = OK, body = Feed))
)]
pub async fn set_feed(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
    Json(body): Json<FeedEnabled>,
) -> AppResult<Json<Feed>> {
    session.require_admin()?;
    let enabled = i64::from(body.enabled);
    let done = sqlx::query!(
        "UPDATE feeds SET enabled = ?, tried_at = CASE WHEN ? = 1 THEN NULL ELSE tried_at END WHERE id = ?",
        enabled,
        enabled,
        id
    )
    .execute(&state.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(feed_of(&state.db, id).await?))
}

/// Deletes a feed with its stories and their picture files.
#[utoipa::path(
    delete,
    path = "/api/feeds/{id}",
    params(("id" = i64, Path)),
    responses((status = NO_CONTENT))
)]
pub async fn remove_feed(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    session.require_admin()?;
    let pics = sqlx::query!(
        "SELECT key FROM story_pictures WHERE story_id IN (SELECT id FROM stories WHERE feed_id = ?)",
        id
    )
    .fetch_all(&state.db)
    .await?;
    let done = sqlx::query!("DELETE FROM feeds WHERE id = ?", id)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    // The stories and their picture rows went with the feed; the files go when nothing names them.
    drop_files(
        &state,
        &pics.into_iter().map(|r| r.key).collect::<Vec<String>>(),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// A story's picture: served only when the key is in the database, so nobody can have the
/// server fetch an address of their choosing. Kept under `img/news/`, counted while it streams
/// in, and only the five kept kinds, told by their first bytes; never an SVG.
pub async fn picture(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> AppResult<Response> {
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::NotFound);
    }
    let address: Option<String> = sqlx::query_scalar!(
        r#"SELECT url FROM story_pictures WHERE key = ? LIMIT 1"#,
        key
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(address) = address else {
        return Err(AppError::NotFound);
    };
    let url = check_url(&state.news, &address).map_err(|_| AppError::NotFound)?;
    let dir = state.data.join("img").join("news");
    let file = images::cache_path(&dir, url.as_str());
    let bytes = match tokio::fs::read(&file).await {
        // A file left empty or broken by a power cut is no picture: it is fetched again.
        Ok(bytes) if PICTURE_TYPES.contains(&images::sniff(&bytes)) => bytes,
        // Pictures are fetched only when one is looked at, and kept the first time.
        _ => keep_picture(&state.news, &dir, url.as_str())
            .await
            .map_err(|_| AppError::NotFound)?,
    };
    Ok(images::image_response(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rule_tells_public_from_own_network() {
        for ip in [
            "8.8.8.8",
            "93.184.216.34",
            "100.63.255.255",
            "172.32.0.1",
            "2001:4860:4860::8888",
            "::ffff:8.8.8.8",
            "2002:808:808::1",
        ] {
            assert!(is_public_address(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.10.10",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "100.64.0.1",
            "100.127.255.255",
            "192.0.0.1",
            "198.18.5.5",
            "198.19.255.255",
            "192.0.2.1",
            "198.51.100.7",
            "203.0.113.9",
            "240.1.1.1",
            "::1",
            "::",
            "fc00::1",
            "fdff:1::2",
            "fe80::42",
            "64:ff9b::808:808",
            "2001:db8::dead",
            "2002:a0a:a0a::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.0.1",
            "::127.0.0.1",
        ] {
            assert!(!is_public_address(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn a_literal_on_the_own_network_is_refused_but_a_name_goes_to_the_resolver() {
        let news = News::new(is_public_address).unwrap();
        for url in [
            "http://127.0.0.1/feed",
            "http://[::1]/feed",
            "http://10.0.0.1/",
            "http://[::ffff:127.0.0.1]/",
            "http://192.168.0.1:8080/x",
        ] {
            let err = check_url(&news, url).unwrap_err();
            assert_eq!(err.to_string(), NOT_PUBLIC, "{url}");
        }
        // A name is not a literal: it passes the check and the resolver tells it later.
        assert!(check_url(&news, "https://example.com/feed").is_ok());
        assert!(check_url(&news, "http://localhost:8080/feed").is_ok());
        // Not web addresses, and ones with a user or password, are refused as feeds.
        for url in [
            "ftp://example.com/",
            "file:/etc/passwd",
            "http://user:pw@example.com/",
            "not a url",
        ] {
            assert_eq!(
                check_url(&news, url).unwrap_err().to_string(),
                NOT_FEED,
                "{url}"
            );
        }
    }

    #[test]
    fn one_reader_at_a_time_a_feed() {
        let news = News::new(is_public_address).unwrap();
        assert!(news.claim(7));
        assert!(!news.claim(7), "a second reader claimed the same feed");
        assert!(news.running());
        news.release(7);
        assert!(!news.running());
        assert!(news.claim(7));
    }

    #[tokio::test]
    async fn a_redirect_to_the_own_network_is_refused() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // A small local server: the feed at 127.0.0.1 moves to an address on the own network.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut asked = [0; 1024];
                    let _ = stream.read(&mut asked).await;
                    let head = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.2/feed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(head.as_bytes()).await;
                });
            }
        });
        // A rule that refuses only 127.0.0.2: the feed's own address is allowed, the jump is not.
        let news = News::new(|ip| ip != IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2))).unwrap();
        let err = news
            .client()
            .get(format!("http://{at}/feed"))
            .send()
            .await
            .unwrap_err();
        assert_eq!(map_reqwest(&err).to_string(), NOT_PUBLIC);
    }

    #[test]
    fn the_storys_page_is_not_its_comments() {
        // Blogger lists the comments feed first, and an RSS item may put its comments before
        // its link: neither is the story's page.
        let atom = br#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Blog</title>
  <id>urn:uuid:1</id>
  <updated>2024-05-03T00:00:00Z</updated>
  <entry>
    <title>Story</title>
    <id>e1</id>
    <updated>2024-05-01T00:00:00Z</updated>
    <published>2024-05-01T00:00:00Z</published>
    <link rel="replies" href="https://example.com/story/comments" />
    <link rel="edit" href="https://example.com/story/edit" />
    <link rel="self" href="https://example.com/story/self" />
    <link rel="alternate" href="https://example.com/story" />
    <summary>Hi.</summary>
  </entry>
</feed>"#;
        let url = reqwest::Url::parse("https://example.com/feed.atom").unwrap();
        let got = gathered(atom, None, &url).unwrap();
        assert_eq!(got.stories[0].url, "https://example.com/story");
        let rss = br#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Blog</title>
    <link>https://example.com/</link>
    <item>
      <title>Story</title>
      <comments>https://example.com/story/comments</comments>
      <link>https://example.com/story</link>
      <guid>r1</guid>
      <description>Hi.</description>
    </item>
  </channel>
</rss>"#;
        let url = reqwest::Url::parse("https://example.com/feed.rss").unwrap();
        let got = gathered(rss, None, &url).unwrap();
        assert_eq!(got.stories[0].url, "https://example.com/story");
    }

    #[test]
    fn a_title_with_an_entity_is_plain_text() {
        // A WordPress feed writes its titles as CDATA with entities the library leaves alone:
        // the title and the feed's name take the summary's road.
        let xml = br#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title><![CDATA[Kamigawa&#8217;s Feed]]></title>
    <link>https://example.com/</link>
    <item>
      <title><![CDATA[Kamigawa&#8217;s best decks]]></title>
      <link>https://example.com/kamigawa</link>
      <guid>k1</guid>
      <description>Decks.</description>
    </item>
  </channel>
</rss>"#;
        let url = reqwest::Url::parse("https://example.com/feed").unwrap();
        let got = gathered(xml, None, &url).unwrap();
        assert_eq!(got.name, "Kamigawa\u{2019}s Feed");
        assert_eq!(got.stories[0].title, "Kamigawa\u{2019}s best decks");
    }

    #[test]
    fn a_changed_title_does_not_make_a_second_story() {
        // The library would fill a missing id from the link and the title together; the
        // story's id is its link alone, so a fixed typo does not store the story twice.
        let xml = |title: &str| {
            format!(
                r#"<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Blog</title>
    <link>https://example.com/</link>
    <item>
      <title>{title}</title>
      <link>https://example.com/story</link>
      <description>Hi.</description>
    </item>
  </channel>
</rss>"#
            )
        };
        let url = reqwest::Url::parse("https://example.com/feed").unwrap();
        let first = gathered(xml("A typo").as_bytes(), None, &url).unwrap();
        let again = gathered(xml("The fix").as_bytes(), None, &url).unwrap();
        assert_eq!(first.stories[0].guid, "https://example.com/story");
        assert_eq!(first.stories[0].guid, again.stories[0].guid);
    }
}
