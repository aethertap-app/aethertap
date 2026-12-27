//! Turning a story's HTML into the markdown Aethertap keeps. The outlet's own HTML never reaches
//! the browser: `htmd` parses with html5ever, the tags that may not be drawn are skipped whole,
//! and the conventions the web side draws these from are handlers here: card links, card and deck
//! blocks, video links and pictures. A last pass unwraps the links that lead somewhere other
//! than this app, http or https; a `<` that could open a tag keeps the library's backslash, and
//! the markdown reader shows it as the text it escapes.
use crate::error::{AppError, AppResult};
use htmd::element_handler::{Element, ElementHandler, HandlerResult, Handlers};
use htmd::node::Node;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};

/// One story's HTML is cut off here: a body this size is refused, and the story is kept without
/// one, rather than parsed or walked at all.
pub const MAX_HTML: usize = 1024 * 1024;
/// Trees deeper than this are refused too: the walk below is recursive, and a story this nested
/// is not a story.
const MAX_DEPTH: usize = 400;
/// More tags than this in one story and it is refused before the parse, which takes the square
/// of the nesting.
const MAX_TAGS: usize = 20_000;
/// The tags skipped whole, content and all. A caption goes too: a table walks its caption and
/// walks it again when it holds no rows, so a caption holding a table again doubles the work at
/// every level; real captions of a table go with it.
const SKIP: [&str; 10] = [
    "script", "style", "svg", "noscript", "object", "embed", "form", "input", "button", "caption",
];

/// What `convert` made of a story's HTML.
#[derive(Debug)]
pub struct Converted {
    /// The story's markdown.
    pub text: String,
    /// Every picture address to fetch and keep, the item's own first, then the body's in order,
    /// each once.
    pub pictures: Vec<String>,
    /// The order the story may use them as its picture: the item's own first, then the body's
    /// pictures that are not inside a link to another host's page.
    pub pick: Vec<String>,
}

/// One picture the scan found in the body.
struct Pic {
    url: String,
    /// False when the picture sits inside a link to another host's page: an advert, not the
    /// story's.
    eligible: bool,
}

/// Converts one story's HTML. `base` is the story's link, which relative addresses resolve
/// against; `media` is the item's own picture, if it has one. An HTML too large or too deep is
/// refused with an error, and the caller keeps the story without a body.
pub fn convert(html: &str, base: &reqwest::Url, media: Option<&str>) -> AppResult<Converted> {
    if html.len() > MAX_HTML {
        return Err(AppError::bad("This story is too large to read"));
    }
    // html5ever takes the square of the nesting, so a tree with more tags than a story could
    // hold is refused before it is parsed at all.
    if html.matches('<').count() > MAX_TAGS {
        return Err(AppError::bad("This story is too large to read"));
    }
    let pics: Arc<Mutex<Vec<Pic>>> = Arc::new(Mutex::new(Vec::new()));
    // The library pads every row of a table to its longest cell: thousands of short rows beside
    // one long cell would grow the markdown past any cap. The padding is off. A `<pre>` with no
    // code inside is a decklist whose lines are the story: it becomes a code block, and its
    // line breaks stay.
    let options = htmd::options::Options {
        pad_table_cells: false,
        bare_pre_as_code_block: true,
        ..Default::default()
    };
    let md = htmd::HtmlToMarkdown::builder()
        .options(options)
        .skip_tags(SKIP.to_vec())
        .add_handler(vec!["a"], StoryA { base: base.clone() })
        .add_handler(
            vec!["img"],
            StoryImg {
                base: base.clone(),
                pics: Arc::clone(&pics),
            },
        )
        .add_handler(vec!["iframe"], StoryIframe { base: base.clone() })
        .add_handler(vec!["div"], StoryDiv)
        .add_handler(vec!["span"], StorySpan)
        .add_handler(vec!["i"], StoryI)
        .add_handler(vec!["em", "strong", "b"], StoryInline)
        .build();
    let tree = md
        .html_to_tree(html)
        .map_err(|e| AppError::Internal(format!("story html: {e}")))?;
    if tree_depth(&tree.root()) > MAX_DEPTH {
        return Err(AppError::bad("This story is nested too deep"));
    }
    let text = md
        .convert(&tree)
        .map_err(|e| AppError::Internal(format!("story markdown: {e}")))?;
    let mut found: Vec<String> = Vec::new();
    let mut chosen: Vec<String> = Vec::new();
    if let Some(media) = media
        && let Ok(url) = base.join(media)
        && matches!(url.scheme(), "http" | "https")
    {
        // The item's own picture takes the same road as the body's: a thumbnail's ending
        // comes off, so the two match and the body's copy of it is the one that leaves.
        let url = without_size(&url);
        found.push(url.as_str().to_owned());
        chosen.push(url.as_str().to_owned());
    }
    let taken = std::mem::take(
        &mut *pics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
    );
    for pic in taken {
        if !found.contains(&pic.url) {
            found.push(pic.url.clone());
        }
        if pic.eligible && !chosen.contains(&pic.url) {
            chosen.push(pic.url);
        }
    }
    Ok(Converted {
        text: tidy_blocks(&neutralize(&text)),
        pictures: found,
        pick: chosen,
    })
}

/// The depth of a tree, counted without recursion: 100,000 nested elements must not overflow the
/// stack on the way to refusing them.
fn tree_depth(root: &Node<'_>) -> usize {
    let mut stack = vec![(root.clone(), 1usize)];
    let mut deepest = 1;
    while let Some((node, depth)) = stack.pop() {
        deepest = deepest.max(depth);
        // first_child and next_sibling hand back nodes of the tree's own lifetime, so the walk
        // needs no recursion and cannot overflow on a very deep tree.
        let mut child = node.first_child();
        while let Some(c) = child {
            stack.push((c.clone(), depth + 1));
            child = c.next_sibling();
        }
    }
    deepest
}

/// The key a picture's address is kept under: its hex SHA-256, the name of its file in
/// `img/news/`.
pub fn picture_key(url: &str) -> String {
    hex::encode(Sha256::digest(url.as_bytes()))
}

fn result(content: String) -> HandlerResult {
    HandlerResult {
        content,
        markdown_translated: true,
    }
}

fn empty() -> HandlerResult {
    result(String::new())
}

/// `<a>`: a card link becomes `[text](#card:NAME)`; any other link is kept only when it leads
/// somewhere http or https, made absolute against the story's link, and unwrapped to its text
/// otherwise. A picture that is a link's only content drops the link.
struct StoryA {
    base: reqwest::Url,
}

impl ElementHandler for StoryA {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        let attrs = element.node.attrs();
        let card = match attrs.get("data-card-name") {
            Some(name) => Some(name),
            None if class_is(&attrs, "edhrecp__link-a") => attrs.get("content"),
            None => None,
        }
        .filter(|n| !n.trim().is_empty())
        .map(str::to_owned);
        if let Some(name) = card {
            let name = straight_name(&name);
            let text = node_text(element.node);
            let text = text.trim();
            let text = escape_text(if text.is_empty() { &name } else { text });
            return Some(result(format!("[{text}](#card:{})", percent(&name))));
        }
        let url = attrs
            .get("href")
            .and_then(|h| self.base.join(h).ok())
            .filter(|u| matches!(u.scheme(), "http" | "https"));
        let Some(url) = url else {
            // Not a web address after all: the text stays, the link goes.
            return Some(handlers.walk_children(element.node, element.context));
        };
        if holds_block(element.node) {
            // A card or deck block inside the link: the link gives up its marks and the
            // children come out as they convert, the block standing on its own lines.
            return Some(handlers.walk_children(element.node, element.context));
        }
        let content = handlers
            .walk_children(element.node, element.context)
            .content;
        let trimmed = content.trim();
        if single_picture(trimmed) {
            return Some(result(trimmed.to_owned()));
        }
        Some(result(inline_link(&content, url.as_str())))
    }
}

/// `<img>`: `![alt](/img/news/<key>)` at once, the key being the address's SHA-256; trackers and
/// pictures of no http or https address are dropped.
struct StoryImg {
    base: reqwest::Url,
    pics: Arc<Mutex<Vec<Pic>>>,
}

impl ElementHandler for StoryImg {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        let _ = handlers;
        let attrs = element.node.attrs();
        let Some(url) = best_picture(&attrs, &self.base) else {
            return Some(empty());
        };
        // A picture 2 px or less in width or height is a tracker: dropped whole.
        if tiny(&attrs) {
            return Some(empty());
        }
        let alt = escape_text(attrs.get("alt").unwrap_or(""));
        let mut eligible = true;
        let mut parent = element.node.parent();
        while let Some(node) = parent {
            if node.tag_name() == Some("a") {
                eligible = !node
                    .attrs()
                    .get("href")
                    .is_some_and(|href| advert(&self.base, href));
                break;
            }
            parent = node.parent();
        }
        self.pics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(Pic {
                url: url.as_str().to_owned(),
                eligible,
            });
        Some(result(format!(
            "![{alt}](/img/news/{})",
            picture_key(url.as_str())
        )))
    }
}

/// `<iframe>`: a `YouTube` embed becomes a watch link; anything else is dropped.
struct StoryIframe {
    base: reqwest::Url,
}

impl ElementHandler for StoryIframe {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        let _ = handlers;
        let video = element
            .node
            .attrs()
            .get("src")
            .and_then(|src| self.base.join(src).ok())
            .and_then(|url| youtube_id(&url))
            .map(|id| format!("[Watch on YouTube](https://www.youtube.com/watch?v={id})"));
        match video {
            Some(text) => Some(result(text)),
            None => Some(empty()),
        }
    }
}

/// `<div>`: the EDHREC card block and the Star City Games deck block, and ordinary divs as they
/// were.
struct StoryDiv;

impl ElementHandler for StoryDiv {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        let attrs = element.node.attrs();
        if class_is(&attrs, "edhrecp__cards") {
            let mut names = Vec::new();
            walk(element.node, &mut |node| {
                if node.tag_name() == Some("div")
                    && class_is(&node.attrs(), "edhrecp__card-container")
                    && let Some(name) = node.attrs().get("name")
                {
                    let name = straight_name(&one_line(name));
                    if !name.is_empty() && !names.contains(&name) {
                        names.push(name);
                    }
                }
            });
            if names.is_empty() {
                return Some(empty());
            }
            return Some(result(standalone(fenced("cards", &names.join("\n")))));
        }
        if class_is(&attrs, "scg-deck") {
            return Some(result(standalone(scg_deck(element.node))));
        }
        handlers
            .fallback(element)
            .or_else(|| Some(handlers.walk_children(element.node, element.context)))
    }
}

/// `<span>`: the EDHREC deck block, and ordinary spans as they were.
struct StorySpan;

impl ElementHandler for StorySpan {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        let attrs = element.node.attrs();
        if class_is(&attrs, "edhrecp__deck-s") {
            let name = attrs.get("name").unwrap_or("");
            let cards = attrs.get("cards").unwrap_or("");
            return Some(result(standalone(edhrec_deck(name, cards))));
        }
        if let Some(symbols) = mana(&attrs) {
            return Some(result(symbols));
        }
        if holds_block(element.node) {
            // htmd's own span handler trims the line endings around its content, which would
            // run a block's fences into the words beside it: the plain span goes, its children
            // come out as they convert.
            return Some(handlers.walk_children(element.node, element.context));
        }
        handlers
            .fallback(element)
            .or_else(|| Some(handlers.walk_children(element.node, element.context)))
    }
}

/// `<i>`: a mana symbol element, `<i class="ms ms-cost ms-r">`, becomes its symbol; any other
/// italic stays as it was.
struct StoryI;

impl ElementHandler for StoryI {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        if holds_block(element.node) {
            return Some(handlers.walk_children(element.node, element.context));
        }
        if let Some(symbols) = mana(&element.node.attrs()) {
            return Some(result(symbols));
        }
        handlers
            .fallback(element)
            .or_else(|| Some(handlers.walk_children(element.node, element.context)))
    }
}

/// `<em>`, `<strong>` and `<b>`: an inline element that holds a card or deck block gives up its
/// own marks and hands on its children as they convert, so the block stands on its own lines and
/// any words beside it stay plain; any other inline element is drawn as htmd draws it.
struct StoryInline;

impl ElementHandler for StoryInline {
    fn handle(&self, handlers: &dyn Handlers, element: &Element) -> Option<HandlerResult> {
        if holds_block(element.node) {
            return Some(handlers.walk_children(element.node, element.context));
        }
        handlers
            .fallback(element)
            .or_else(|| Some(handlers.walk_children(element.node, element.context)))
    }
}

/// Whether an element holds one of the converter's blocks among its descendants at any depth: a
/// card row, a Star City Games deck or an EDHREC deck span.
fn holds_block(node: &Node<'_>) -> bool {
    let mut found = false;
    walk(node, &mut |n| {
        found |= match n.tag_name() {
            Some("div") => {
                class_is(&n.attrs(), "edhrecp__cards") || class_is(&n.attrs(), "scg-deck")
            }
            Some("span") => class_is(&n.attrs(), "edhrecp__deck-s"),
            _ => false,
        };
    });
    found
}

/// The mana symbols an element's classes carry: the `ms-` classes that are symbols, in order.
/// The symbol grammar tells the classes that are no symbol, cost, shadow, fw and the like, out
/// by itself; any other class gives nothing. None when the element is no mana element at all.
fn mana(attrs: &htmd::node::NodeAttrs<'_>) -> Option<String> {
    let class = attrs.get("class")?;
    let tokens: Vec<&str> = class.split_whitespace().collect();
    if !tokens.iter().any(|c| c.eq_ignore_ascii_case("ms")) {
        return None;
    }
    let mut out = String::new();
    for token in tokens {
        let lowered = token.to_ascii_lowercase();
        let Some(sym) = lowered.strip_prefix("ms-") else {
            continue;
        };
        if let Some(s) = symbol(sym) {
            out.push('{');
            out.push_str(&s);
            out.push('}');
        }
    }
    Some(out)
}

/// One `ms-` class as a symbol: the single letters and digits, tap and untap, and the two-letter
/// hybrids, `wu` being `{W/U}` and `2w` `{2/W}`; anything else is no symbol.
fn symbol(s: &str) -> Option<String> {
    match s.chars().count() {
        1 => {
            let c = s.chars().next()?;
            if "wubrgcxs".contains(c) {
                Some(c.to_ascii_uppercase().to_string())
            } else if c.is_ascii_digit() {
                Some(c.to_string())
            } else {
                None
            }
        }
        2 => {
            let mut chars = s.chars();
            let a = chars.next()?;
            let b = chars.next()?;
            let first = if "wubrg".contains(a) {
                a.to_ascii_uppercase().to_string()
            } else if a.is_ascii_digit() {
                a.to_string()
            } else {
                return None;
            };
            if "wubrgp".contains(b) {
                Some(format!("{first}/{}", b.to_ascii_uppercase()))
            } else {
                None
            }
        }
        _ => match s {
            "tap" => Some("T".to_owned()),
            "untap" => Some("Q".to_owned()),
            _ => None,
        },
    }
}

/// The address of a picture to keep: with a `srcset`, its widest candidate of at most 1600w,
/// when that is wider than the `src`'s own width; then a `-<W>x<H>` ending of at most 300 wide
/// dropped from the file name, as a blown up thumbnail's is.
fn best_picture(attrs: &htmd::node::NodeAttrs<'_>, base: &reqwest::Url) -> Option<reqwest::Url> {
    let src = attrs.get("src")?;
    let width = attrs
        .get("width")
        .and_then(|v| {
            v.trim()
                .chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse::<u32>()
                .ok()
        })
        .unwrap_or(0);
    let mut chosen = src.to_owned();
    if let Some(srcset) = attrs.get("srcset") {
        let mut best: Option<(u32, String)> = None;
        for part in srcset.split(',') {
            let mut words = part.split_whitespace();
            let (Some(url), Some(desc)) = (words.next(), words.next_back()) else {
                continue;
            };
            // An address that does not open a web address is the tail of one that holds a
            // comma, as Substack and Cloudinary addresses do: the src stays.
            if !url.starts_with("http") && !url.starts_with('/') {
                continue;
            }
            let Some(w) = desc
                .strip_suffix(['w', 'W'])
                .and_then(|v| v.parse::<u32>().ok())
            else {
                continue;
            };
            if w <= 1600 && best.as_ref().is_none_or(|(bw, _)| w > *bw) {
                best = Some((w, url.to_owned()));
            }
        }
        if let Some((w, url)) = best
            && w > width
        {
            chosen = url;
        }
    }
    let url = base.join(&chosen).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    Some(without_size(&url))
}

/// Drops a `-<W>x<H>` ending of at most 300 wide from an address's file name: what a thumbnail
/// carries and a full size does not.
fn without_size(url: &reqwest::Url) -> reqwest::Url {
    let text = url.as_str();
    let cut = text.find(['?', '#']).unwrap_or(text.len());
    let (head, tail) = text.split_at(cut);
    let Some(slash) = head.rfind('/') else {
        return url.clone();
    };
    let file = &head[slash + 1..];
    let Some(dot) = file.rfind('.') else {
        return url.clone();
    };
    let stem = &file[..dot];
    let Some(dash) = stem.rfind('-') else {
        return url.clone();
    };
    let Some((w, h)) = stem[dash + 1..].split_once('x') else {
        return url.clone();
    };
    let digits = |v: &str| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit());
    if !(digits(w) && digits(h) && w.parse::<u32>().is_ok_and(|wide| wide <= 300)) {
        return url.clone();
    }
    let mut whole = String::with_capacity(text.len());
    whole.push_str(&head[..=slash]);
    whole.push_str(&file[..dash]);
    whole.push_str(&file[dot..]);
    whole.push_str(tail);
    reqwest::Url::parse(&whole).unwrap_or_else(|_| url.clone())
}

/// Whether an attribute's class holds the given token.
fn class_is(attrs: &htmd::node::NodeAttrs<'_>, wanted: &str) -> bool {
    attrs.get("class").is_some_and(|class| {
        class
            .split_whitespace()
            .any(|c| c.eq_ignore_ascii_case(wanted))
    })
}

/// Whether a link leads to another host's page rather than to a picture file: a picture inside
/// such a link is an advert.
fn advert(base: &reqwest::Url, href: &str) -> bool {
    base.join(href).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host_str() != base.host_str()
            && !picture_file(&url)
    })
}

/// Whether an address points at a picture file, by its path's end.
fn picture_file(url: &reqwest::Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"]
        .iter()
        .any(|ext| path.ends_with(ext))
}

/// Whether a picture is 2 px or less in width or height, by its attributes.
fn tiny(attrs: &htmd::node::NodeAttrs<'_>) -> bool {
    ["width", "height"].iter().any(|name| {
        attrs.get(name).is_some_and(|v| {
            v.trim()
                .chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
                .parse::<u32>()
                .is_ok_and(|n| n <= 2)
        })
    })
}

/// The `YouTube` video id of an embed address, when it is one.
fn youtube_id(url: &reqwest::Url) -> Option<String> {
    let host = url
        .host_str()?
        .trim_start_matches("www.")
        .trim_start_matches("m.");
    if host != "youtube.com" && host != "youtube-nocookie.com" {
        return None;
    }
    let id = url
        .path()
        .strip_prefix("/embed/")?
        .split(['/', '?', '#'])
        .next()?;
    (!id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')))
    .then(|| id.to_owned())
}

/// Percent-encodes everything but the unreserved characters, parentheses among them.
const HEX: &[u8; 16] = b"0123456789ABCDEF";

fn percent(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push(HEX[usize::from(b >> 4)] as char);
                out.push(HEX[usize::from(b & 0x0F)] as char);
            }
        }
    }
    out
}

/// Escapes the characters that would otherwise open markdown syntax in text kept as text.
fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '<' | '[' | ']' | '\\' | '*' | '_' | '`') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A card name as the cards know it: the curly apostrophes a feed sets with become the straight
/// one, so the name finds its card. Text around a name stays as it is.
fn straight_name(s: &str) -> String {
    if s.contains('\u{2018}') || s.contains('\u{2019}') {
        s.chars()
            .map(|c| match c {
                '\u{2018}' | '\u{2019}' => '\'',
                _ => c,
            })
            .collect()
    } else {
        s.to_owned()
    }
}

/// One line of text: no line breaks, no control characters, spaces collapsed.
fn one_line(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The text of a node and all its descendants, as one piece.
fn node_text(node: &Node<'_>) -> String {
    let mut out = String::new();
    collect_text(node, &mut out);
    out
}

fn collect_text(node: &Node<'_>, out: &mut String) {
    if let Some(text) = node.text() {
        out.push_str(&text);
        return;
    }
    for child in &node.children() {
        collect_text(&child, out);
    }
}

/// A walk of a node and all its descendants.
fn walk(node: &Node<'_>, visit: &mut impl FnMut(&Node<'_>)) {
    visit(node);
    for child in &node.children() {
        walk(&child, visit);
    }
}

/// An inline markdown link: the content on one line, the address escaped so it cannot break out.
fn inline_link(content: &str, href: &str) -> String {
    let text: String = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = text.trim();
    let mut target = String::with_capacity(href.len());
    for c in href.chars() {
        match c {
            '(' | ')' => {
                target.push('\\');
                target.push(c);
            }
            c if c.is_whitespace() => target.push_str("%20"),
            _ => target.push(c),
        }
    }
    format!(
        "[{}]({})",
        if text.is_empty() { href } else { text },
        target
    )
}

/// Whether the content is nothing but one picture of this app's.
fn single_picture(content: &str) -> bool {
    content.starts_with("![")
        && content.ends_with(')')
        && content.matches("](").count() == 1
        && content.contains("](/img/news/")
}

/// A fenced block: the fence longer than any run of backticks inside, as the conventions ask.
fn fenced(info: &str, body: &str) -> String {
    if body.is_empty() {
        return String::new();
    }
    let mut run = 0;
    let mut longest = 0;
    for c in body.chars() {
        run = if c == '`' { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    let fence = "`".repeat((longest + 1).max(3));
    format!("{fence}{info}\n{body}\n{fence}")
}

/// A block on empty lines of its own, so no line holds words and a fence together, whatever the
/// words' markup was. Where the block already stands alone, `tidy_blocks` cuts the extra empty
/// lines back to at most one.
fn standalone(md: String) -> String {
    if md.is_empty() {
        md
    } else {
        format!("\n\n{md}\n\n")
    }
}

/// An EDHREC deck block: the name, then each board's cards, only the boards that have any.
fn edhrec_deck(name: &str, cards: &str) -> String {
    let mut boards: [Vec<String>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut board = 1;
    for line in cards.lines() {
        let line = one_line(line);
        if line.len() > 1 && line.starts_with('[') && line.ends_with(']') {
            let group = line[1..line.len() - 1].to_ascii_lowercase();
            board = if group.starts_with('/') {
                1
            } else {
                match group.as_str() {
                    "commander" | "commanders" => 0,
                    "sideboard" | "side" => 2,
                    _ => 1,
                }
            };
            continue;
        }
        let card = line.strip_prefix('*').unwrap_or(&line);
        if card.is_empty() || card.starts_with('[') {
            continue;
        }
        boards[board].push(straight_name(card));
    }
    deck_block(&one_line(name), &boards)
}

/// A Star City Games deck block: its title, then each card by its zone.
fn scg_deck(node: &Node<'_>) -> String {
    let mut name = String::new();
    let mut boards: [Vec<String>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    walk(node, &mut |child| {
        let attrs = child.attrs();
        match child.tag_name() {
            Some("h1") if name.is_empty() && class_is(&attrs, "scg-deck__title") => {
                name = one_line(&node_text(child));
            }
            Some("div") if class_is(&attrs, "scg-deck-card") => {
                let count = attrs
                    .get("data-count")
                    .and_then(|v| v.trim().parse::<u32>().ok())
                    .unwrap_or(1);
                if let Some(card) = attrs
                    .get("data-card-name")
                    .map(|v| straight_name(&one_line(v)))
                    && !card.is_empty()
                {
                    let zone = attrs
                        .get("data-zone-name")
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let board = match zone.as_str() {
                        "commander" | "commanders" => 0,
                        "sideboard" | "side" => 2,
                        _ => 1,
                    };
                    boards[board].push(format!("{count} {card}"));
                }
            }
            _ => {}
        }
    });
    deck_block(&name, &boards)
}

/// The deck fence: the name is always the first line, an empty one when it has none, then each
/// board that has cards under its header, blank lines between.
fn deck_block(name: &str, boards: &[Vec<String>; 3]) -> String {
    let headers = ["Commander", "Deck", "Sideboard"];
    let mut parts: Vec<String> = Vec::new();
    for (board, cards) in boards.iter().enumerate() {
        if cards.is_empty() {
            continue;
        }
        let mut text = String::from(headers[board]);
        for card in cards {
            text.push('\n');
            text.push_str(card);
        }
        parts.push(text);
    }
    if parts.is_empty() {
        // No cards at all: nothing to show.
        return String::new();
    }
    fenced("deck", &format!("{}\n{}", name, parts.join("\n\n")))
}

/// Leaves the picture out of the body when the body's first block is that same picture, since
/// the window shows it on top.
pub fn drop_first_picture(md: &str, key: &str) -> String {
    let trimmed = md.trim_start();
    let end = trimmed.find('\n').unwrap_or(trimmed.len());
    let first = trimmed[..end].trim_end();
    let mine = first.starts_with("![")
        && first.ends_with(&format!("](/img/news/{key})"))
        && first.matches("](").count() == 1;
    if mine {
        trimmed[end..].trim_start_matches(['\n', '\r']).to_owned()
    } else {
        md.to_owned()
    }
}

/// The markdown as plain text: what is fenced is left out, links and pictures only their text,
/// the marks of headings, quotes and lists gone, whitespace one space.
pub fn plain(md: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for line in md.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            inside = !inside;
            continue;
        }
        if inside {
            continue;
        }
        // The markers come off the markdown as the converter wrote it, before `strip_links`:
        // a sign the converter escaped with a backslash is the story's own and stays, while a
        // bare marker is structure and goes.
        let mut line = t;
        // A quote's `>`, as many as nest.
        while let Some(rest) = line.strip_prefix('>') {
            line = rest.trim_start();
        }
        // A heading's `#` signs, only when a space follows the run of them: "#1" keeps its.
        let hashes = line.trim_start_matches('#');
        if hashes.len() < line.len() && hashes.starts_with(' ') {
            line = hashes.trim_start();
        }
        // A leading `*`, `-` or `+` is a list marker only when a space follows it: the sign
        // of "+1/+1" is the story's own.
        if let Some(rest) = line.strip_prefix(['*', '-', '+'])
            && rest.starts_with(' ')
        {
            line = rest.trim_start();
        }
        let line = strip_links(line);
        out.push_str(line.trim());
        out.push(' ');
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether the body holds a fenced block with the given info string, such as a `deck` or a
/// `cards` block: the line a fence opens with, counted wherever it stands. htmd escapes the
/// backticks of ordinary text, so an escaped run is no fence.
pub fn has_block(md: &str, info: &str) -> bool {
    md.lines().any(|line| {
        let t = line.trim_start();
        let Some(rest) = t.strip_prefix("```").or_else(|| t.strip_prefix("~~~")) else {
            return false;
        };
        rest.split_whitespace().next() == Some(info)
    })
}

/// Cuts the closing `WordPress` paragraph from the end of a body: "The post NAME appeared first on
/// SITE" says nothing about the story.
pub fn cut_wordpress_paragraph(md: &str) -> String {
    let trimmed = md.trim_end();
    let whole = trimmed.trim_start();
    if whole.starts_with("The post ") && whole.contains(" appeared first on ") {
        return String::new();
    }
    if let Some(split) = trimmed.rfind("\n\n") {
        let (head, last) = trimmed.split_at(split);
        let last = last.trim_start();
        if last.starts_with("The post ") && last.contains(" appeared first on ") {
            let head = head.trim_end();
            if head.is_empty() {
                return String::new();
            }
            return format!("{head}\n");
        }
    }
    md.to_owned()
}

/// Cuts the closing "The post NAME appeared first on SITE" sentence from plain text, the same
/// tail in the excerpt.
pub fn cut_wordpress_sentence(text: &str) -> String {
    let Some(at) = text.rfind(" appeared first on ") else {
        return text.to_owned();
    };
    // The sentence that carries it is the one starting with "The post ": the last one before
    // the tail, whatever ended the sentence before it.
    let Some(start) = text[..at].rfind("The post ") else {
        return text.to_owned();
    };
    text[..start].trim_end().to_owned()
}

/// No paragraph of only white space, U+00A0 among the white, and at most one empty line
/// between blocks; what a fence holds is left as it is.
fn tidy_blocks(md: &str) -> String {
    let blank = |line: &str| {
        line.chars()
            .all(|c| matches!(c, ' ' | '\t' | '\r' | '\u{a0}'))
    };
    let mut out: Vec<&str> = Vec::new();
    let mut inside = false;
    // The empty lines seen since the last block line, collapsed to one.
    let mut empties = 0;
    for line in md.lines() {
        let t = line.trim_start();
        let fence = t.starts_with("```") || t.starts_with("~~~");
        if fence {
            inside = !inside;
        }
        if inside || fence {
            out.push(line);
            empties = 0;
            continue;
        }
        if blank(line) {
            empties += 1;
            continue;
        }
        if empties > 0 && !out.is_empty() {
            out.push("");
        }
        empties = 0;
        out.push(line);
    }
    out.join("\n")
}

/// Removes the picture and link syntax, keeping a link's text; a picture goes whole, bang and
/// all. The marks of emphasis and code go too: a real `*`, `_` or backtick arrives escaped from
/// the converter, and its backslash goes with the mark's meaning gone.
fn strip_links(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            // An escape the converter wrote before a real character: the character stays,
            // the backslash goes. Any other backslash stays as it is.
            match s[i + 1..].chars().next() {
                Some(ch) if ch.is_ascii_punctuation() => {
                    out.push(ch);
                    i += 1 + ch.len_utf8();
                }
                _ => {
                    out.push('\\');
                    i += 1;
                }
            }
            continue;
        }
        if bytes[i] == b'!' && bytes.get(i + 1) == Some(&b'[') {
            if let Some((_, end)) = closing(&s[i + 2..]) {
                i += 2 + end;
                continue;
            }
            out.push('!');
            i += 1;
            continue;
        }
        if bytes[i] == b'[' {
            if let Some((inner, end)) = closing(&s[i + 1..]) {
                out.push_str(&strip_links(inner));
                i += 1 + end;
                continue;
            }
            out.push('[');
            i += 1;
            continue;
        }
        if matches!(bytes[i], b'`' | b'*' | b'_') {
            // A mark of emphasis or code around words, not the story's: a real one of these
            // three arrives escaped, and stayed above.
            i += 1;
            continue;
        }
        let ch = s[i..].chars().next().unwrap_or('\u{0}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// The content of `[...]` and what follows it up to the `)` that closes the link, when there is
/// one on the same line.
fn closing(s: &str) -> Option<(&str, usize)> {
    let end = s.find(']')?;
    let rest = &s[end + 1..];
    if !rest.starts_with('(') {
        return None;
    }
    let close = rest.find(')')?;
    Some((&s[..end], end + close + 2))
}

/// The last pass: a link whose address is not this app's, http or https, is unwrapped to its
/// text. A `<` that could open a tag is left with the library's backslash, which the markdown
/// reader shows as the text it escapes. Fenced blocks are left alone: their content is inert
/// where it is drawn.
fn neutralize(md: &str) -> String {
    let mut out = String::new();
    let mut fenced = false;
    for line in md.split_inclusive('\n') {
        let opens = line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~");
        if fenced {
            fenced = !opens;
            out.push_str(line);
            continue;
        }
        if opens {
            fenced = true;
            out.push_str(line);
            continue;
        }
        sweep_line(line, &mut out);
    }
    out
}

fn sweep_line(line: &str, out: &mut String) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b']' && bytes.get(i + 1) == Some(&b'(') {
            let end = line[i + 2..].find(')').map_or(line.len(), |e| i + 2 + e);
            let target = &line[i + 2..end];
            let okay = target.starts_with("http://")
                || target.starts_with("https://")
                || target.starts_with("/img/news/")
                || target.starts_with('#');
            if !okay
                && let Some(k) = out.rfind('[')
                && out.as_bytes().get(k.wrapping_sub(1)) != Some(&b'\\')
            {
                // Unwrap the link: escape the `[` that opens it, so it stays text.
                out.insert(k, '\\');
            }
            // The `]` and the rest of the line are copied as they are.
        }
        // Copy whole characters, so none is cut in half.
        let ch = line[i..].chars().next().unwrap_or('\u{0}');
        out.push(ch);
        i += ch.len_utf8();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> reqwest::Url {
        reqwest::Url::parse("https://example.com/story/1").unwrap()
    }

    fn md(html: &str) -> String {
        convert(html, &base(), None).unwrap().text
    }

    fn full(html: &str) -> Converted {
        convert(html, &base(), None).unwrap()
    }

    #[test]
    fn a_card_link_becomes_a_card_link() {
        assert_eq!(
            md(r#"<a class="edhrecp__link-a" content="Rocco, Street Chef">Rocco</a>"#),
            "[Rocco](#card:Rocco%2C%20Street%20Chef)"
        );
        // Parentheses are encoded too, and the name's own spaces.
        assert_eq!(
            md(r#"<a href="/x" data-card-name="A (B) &amp; C">t</a>"#),
            "[t](#card:A%20%28B%29%20%26%20C)"
        );
    }

    #[test]
    fn the_card_block_lists_its_names() {
        let html = r#"<div class="edhrecp__cards">
            <div class="edhrecp__card-container" name="Sol Ring"></div>
            <div class="edhrecp__card-container" name="Commander's Sphere"></div>
        </div>"#;
        assert_eq!(md(html), "```cards\nSol Ring\nCommander's Sphere\n```");
    }

    #[test]
    fn raw_html_scripts_and_bad_links_do_not_survive() {
        let html = "<p>Text <script>alert(1)</script>more</p>\
            <style>p{color:red}</style>\
            <a href=\"javascript:alert(1)\">click</a>\
            <a href=\"/safe\">safe</a>\
            <div onmouseover=\"x()\">hover</div>\
            <img src=\"data:text/html,x\">";
        let got = md(html);
        assert!(!got.contains("alert"), "{got}");
        assert!(!got.contains("javascript:"), "{got}");
        assert!(!got.contains("<script"), "{got}");
        assert!(!got.contains("onmouseover"), "{got}");
        assert!(!got.contains("color:red"), "{got}");
        // The safe link stays, made absolute against the story's link.
        assert!(got.contains("[safe](https://example.com/safe)"), "{got}");
        assert!(got.contains("Text") && got.contains("more"), "{got}");
    }

    #[test]
    fn text_that_looks_like_html_is_shown_as_text() {
        let got = md("<p>Use &lt;script&gt; carefully</p>");
        // The library's own backslash is the whole protection: a markdown reader shows `\<`
        // as the character it escapes, and no entity is written on top of it.
        assert!(got.contains("\\<script"), "{got}");
        assert!(!got.contains("&lt;"), "{got}");
    }

    #[test]
    fn a_table_becomes_a_table() {
        let got = md("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>");
        assert!(got.contains('A'), "{got}");
        assert!(got.contains('|'), "{got}");
    }

    #[test]
    fn a_table_of_many_rows_and_one_long_cell_stays_small() {
        // The library pads every row to the longest cell: three thousand short rows beside one
        // long cell would grow the markdown to gigabytes. With the padding off it stays small.
        let mut html = String::from("<table><tr><th>x</th></tr>");
        for _ in 0..3_000 {
            html.push_str("<tr><td>x</td></tr>");
        }
        html.push_str("<tr><td>");
        html.push_str(&"y".repeat(600_000));
        html.push_str("</td></tr></table>");
        let got = md(&html);
        assert!(
            got.len() < 1_000_000,
            "the table grew to {} bytes",
            got.len()
        );
        assert!(got.contains('y'), "the long cell went missing");
    }

    #[test]
    fn a_caption_holding_a_table_does_not_double_the_work() {
        // A table walks its caption, and walks all its children again when it holds no rows: a
        // caption holding a table again doubles the work at every level, and forty of them never
        // end. The caption is skipped whole, so this finishes at once.
        let mut html = String::from("<table><caption>x</caption><thead></thead></table>");
        for _ in 0..40 {
            html = format!("<table><caption>{html}</caption><thead></thead></table>");
        }
        let got = md(&html);
        assert!(got.len() < 10_000, "the story grew to {} bytes", got.len());
    }

    #[test]
    fn a_fence_is_longer_than_any_run_inside() {
        let got = md("<pre><code>a ``` b</code></pre>");
        assert!(got.starts_with("````"), "{got}");
        // The same holds for the blocks this module writes itself.
        let got = fenced("cards", "a `` b");
        assert!(got.starts_with("```"), "{got}");
        let got = fenced("cards", "a ``` b");
        assert!(got.starts_with("````"), "{got}");
    }

    #[test]
    fn the_tracker_goes_and_the_picture_stays() {
        let html = r#"<p><img src="https://cdn.example.com/t.gif" width="1" height="1"></p>
        <p><img src="/pic.jpg" alt="The view"></p>"#;
        let got = full(html);
        assert_eq!(
            got.text.trim(),
            format!(
                "![The view](/img/news/{})",
                picture_key("https://example.com/pic.jpg")
            )
        );
        assert!(!got.text.contains("t.gif"), "{}", got.text);
        assert_eq!(got.pictures, ["https://example.com/pic.jpg"]);
        assert_eq!(got.pick, got.pictures);
    }

    #[test]
    fn a_picture_that_is_a_links_only_content_drops_the_link() {
        let html = r#"<a href="https://example.com/page"><img src="https://cdn.example.com/p.png" alt="p"></a>"#;
        let got = full(html);
        assert_eq!(
            got.text,
            format!(
                "![p](/img/news/{})",
                picture_key("https://cdn.example.com/p.png")
            )
        );
    }

    #[test]
    fn the_items_own_picture_comes_first_and_leaves_the_body_when_it_leads() {
        let html = "<p><img src=\"https://cdn.example.com/a.png\" alt=\"a\"></p><p>Body</p>";
        let got = convert(html, &base(), Some("https://cdn.example.com/own.png")).unwrap();
        assert_eq!(
            got.pictures,
            [
                "https://cdn.example.com/own.png",
                "https://cdn.example.com/a.png"
            ]
        );
        assert_eq!(got.pick, got.pictures);
        // When the body's first picture is the story's picture, it is left out of the body.
        let key = picture_key("https://cdn.example.com/a.png");
        assert_eq!(drop_first_picture(&got.text, &key), "Body");
        // Another picture leads, and the body keeps its first.
        assert_eq!(drop_first_picture(&got.text, "other"), got.text);
    }

    #[test]
    fn the_own_picture_loses_its_thumbnail_ending_too() {
        // The feed names the story's picture with its small ending; the body's copy of it
        // loses the ending. Without the same road the two no longer match, and the window
        // shows the small picture on top and the same picture right below.
        let html = "<p><img src=\"https://h/x-150x150.jpg\" alt=\"a\"></p><p>Body</p>";
        let got = convert(html, &base(), Some("https://h/x-150x150.jpg")).unwrap();
        assert_eq!(got.pictures, ["https://h/x.jpg"]);
        assert_eq!(got.pick, ["https://h/x.jpg"]);
        assert_eq!(
            drop_first_picture(&got.text, &picture_key("https://h/x.jpg")),
            "Body"
        );
    }

    #[test]
    fn an_advert_picture_is_not_the_storys() {
        let html = r#"<p><a href="https://ads.example.com/page"><img src="https://cdn.example.com/ad.png" alt="ad"></a>
        <a href="https://cdn.example.com/full.png"><img src="https://cdn.example.com/real.png" alt="real"></a>
        <img src="https://cdn.example.com/loose.png" alt="loose"></p>"#;
        let got = full(html);
        // The advert is drawn in the body but not offered as the story's picture; a link to a
        // picture file is fine.
        assert_eq!(
            got.pick,
            [
                "https://cdn.example.com/real.png",
                "https://cdn.example.com/loose.png"
            ]
        );
        assert_eq!(got.pictures.len(), 3);
    }

    #[test]
    fn a_youtube_frame_becomes_a_watch_link() {
        for src in [
            "https://www.youtube.com/embed/abc123XY_z",
            "https://youtube-nocookie.com/embed/abc123XY_z",
        ] {
            assert_eq!(
                md(&format!("<figure><iframe src=\"{src}\"></iframe></figure>")),
                "[Watch on YouTube](https://www.youtube.com/watch?v=abc123XY_z)"
            );
        }
        assert_eq!(
            md("<iframe src=\"https://evil.example.com/x\"></iframe>"),
            ""
        );
    }

    #[test]
    fn an_edhrec_deck_block_reads_back_with_its_boards() {
        let cards = "[Commander]\n*1 Rocco, Street Chef\n[/Commander]\n[Artifacts]\n*1 Sol Ring\n*1 Command Tower\n[/Artifacts]\n[Sideboard]\n*1 Disenforce\n[/Sideboard]";
        let html =
            format!(r#"<span class="edhrecp__deck-s" name="Greenfood" cards="{cards}"></span>"#);
        let got = md(&html);
        assert!(got.starts_with("```deck\n"), "{got}");
        // The name is the first line of the block, the boards read back under their headers.
        assert!(got.contains("```deck\nGreenfood\nCommander\n"), "{got}");
        let parsed = crate::decklist::parse(&got["```deck\n".len()..got.len() - "```".len()]);
        let board = |name: &str| {
            parsed
                .lines
                .iter()
                .find(|l| l.name == name)
                .map(|l| l.board)
        };
        assert_eq!(
            board("Rocco, Street Chef"),
            Some(crate::decklist::Board::Commander)
        );
        assert_eq!(board("Sol Ring"), Some(crate::decklist::Board::Main));
        assert_eq!(board("Command Tower"), Some(crate::decklist::Board::Main));
        assert_eq!(board("Disenforce"), Some(crate::decklist::Board::Side));
    }

    #[test]
    fn a_deck_without_a_name_starts_with_an_empty_line() {
        let cards =
            "[Commander]\n*1 Rocco, Street Chef\n[/Commander]\n[Deck]\n*1 Sol Ring\n[/Deck]";
        let html = format!(r#"<span class="edhrecp__deck-s" name="" cards="{cards}"></span>"#);
        let got = md(&html);
        assert!(
            got.starts_with("```deck\n\nCommander\n1 Rocco, Street Chef\n\nDeck\n1 Sol Ring\n```"),
            "{got:?}"
        );
        // And it reads back with nothing else in it.
        let parsed = crate::decklist::parse(&got["```deck\n".len()..got.len() - "```".len()]);
        let boards: Vec<_> = parsed
            .lines
            .iter()
            .map(|l| (l.name.clone(), l.board))
            .collect();
        assert_eq!(
            boards,
            vec![
                (
                    "Rocco, Street Chef".to_owned(),
                    crate::decklist::Board::Commander
                ),
                ("Sol Ring".to_owned(), crate::decklist::Board::Main),
            ]
        );
    }

    #[test]
    fn an_scg_deck_block_reads_back_with_its_boards() {
        let html = r#"<div class="scg-deck">
            <h1 class="scg-deck__title">Mono Green Things</h1>
            <div class="scg-deck-card" data-count="1" data-card-name="Rocco, Street Chef" data-zone-name="Commander"></div>
            <div class="scg-deck-card" data-count="4" data-card-name="Llanowar Elves" data-zone-name="Deck"></div>
            <div class="scg-deck-card" data-count="1" data-card-name="Hurricane" data-zone-name="Sideboard"></div>
            <p>Not kept.</p>
        </div>"#;
        let got = md(html);
        let parsed = crate::decklist::parse(&got["```deck\n".len()..got.len() - "```".len()]);
        let board = |name: &str| {
            parsed
                .lines
                .iter()
                .find(|l| l.name == name)
                .map(|l| (l.quantity, l.board))
        };
        assert_eq!(
            board("Rocco, Street Chef"),
            Some((1, crate::decklist::Board::Commander))
        );
        assert_eq!(
            board("Llanowar Elves"),
            Some((4, crate::decklist::Board::Main))
        );
        assert_eq!(board("Hurricane"), Some((1, crate::decklist::Board::Side)));
        assert!(!got.contains("Not kept"), "{got}");
        assert!(
            got.contains("```deck\nMono Green Things\nCommander\n"),
            "{got}"
        );
    }

    #[test]
    fn names_are_one_line() {
        let html = "<span class=\"edhrecp__deck-s\" name=\"A&#10;B deck\" cards=\"[Deck]&#10;*1 Sol Ring&#10;[/Deck]\"></span>";
        let got = md(html);
        assert!(got.contains("A B deck\nDeck\n1 Sol Ring"), "{got:?}");
    }

    #[test]
    fn the_plains_hide_the_markdown() {
        let text = plain(
            "```\ncards\nSol Ring\n```\n\n# Heading\n\nA [link](https://x.test) and ![p](/img/news/k).",
        );
        assert!(text.contains("Heading"), "{text}");
        assert!(text.contains("link"), "{text}");
        assert!(!text.contains("]("), "{text}");
        // What is fenced is left out, and a picture leaves no bang behind.
        assert!(!text.contains("Sol Ring"), "{text}");
        assert!(!text.contains('!'), "{text}");
        assert_eq!(
            plain("Hi! [x] here\n\n![unclosed"),
            "Hi! [x] here ![unclosed"
        );
    }

    #[test]
    fn a_huge_tree_is_refused_rather_than_walked() {
        // 100,000 nested divs: refused at once, before the parse, which takes the square.
        let deep = "<div>".repeat(100_000);
        let err = convert(&deep, &base(), None).unwrap_err();
        assert!(err.to_string().contains("too large"), "{err}");
        // 1,000 of them parse, and the depth refuses them.
        let deep = "<div>".repeat(1_000);
        let err = convert(&deep, &base(), None).unwrap_err();
        assert!(err.to_string().contains("nested too deep"), "{err}");
        // And one over the size cap, before anything else.
        let big = "<p>".to_owned() + &"x".repeat(MAX_HTML) + "</p>";
        assert!(convert(&big, &base(), None).is_err());
    }

    #[test]
    fn a_sign_of_the_stories_own_survives_plain() {
        // The converter escapes a sign that is the story's own, so plain keeps it: "#1" is no
        // heading, "- Dash" no list, "> Quote" no quote.
        assert_eq!(
            plain(&md("<p>#1 deck in Commander</p>")),
            "#1 deck in Commander"
        );
        assert_eq!(plain(&md("<p>- Dash first</p>")), "- Dash first");
        assert_eq!(plain(&md("<p>&gt; Quote</p>")), "> Quote");
        // Structure still loses its markers: a heading, a list, and a list inside a quote.
        assert_eq!(plain(&md("<h1>A heading</h1>")), "A heading");
        assert_eq!(plain(&md("<ul><li>A list item</li></ul>")), "A list item");
        assert_eq!(
            plain(&md(
                "<blockquote><p><ul><li>A list in a quote</li></ul></p></blockquote>"
            )),
            "A list in a quote"
        );
    }

    #[test]
    fn a_picture_description_holding_a_tag_is_escaped() {
        // The description is written by our own handler, without the converter's escaping: a
        // `<` left bare, a markdown reader takes a tag there before the brackets.
        let got = md(r#"<p><img src="/pic.jpg" alt="&lt;script&gt;"></p>"#);
        assert_eq!(
            got.trim(),
            format!(
                r"![\<script>](/img/news/{})",
                picture_key("https://example.com/pic.jpg")
            )
        );
        // The card link's text goes through the same escape, for the same reason.
        assert_eq!(
            md(r#"<a data-card-name="X">a < b</a>"#),
            r"[a \< b](#card:X)"
        );
    }

    #[test]
    fn plain_leaves_no_markdown_escapes() {
        let text = plain("Dungeons \\& Dragons cost \\$4,500 and read x \\<y now");
        assert_eq!(text, "Dungeons & Dragons cost $4,500 and read x <y now");
    }

    #[test]
    fn the_signs_of_magic_text_survive_plain() {
        // What the converter writes for these five: a real `*` carries a backslash, and the
        // sign of "+1/+1" and "-1/-1" carries none, because it is not followed by a space.
        assert_eq!(
            plain(&md("<p>Tarmogoyf is a */1+* creature</p>")),
            "Tarmogoyf is a */1+* creature"
        );
        assert_eq!(plain(&md("<p>This f*cking deck</p>")), "This f*cking deck");
        assert_eq!(
            plain(&md("<p>+1/+1 counters are back</p>")),
            "+1/+1 counters are back"
        );
        assert_eq!(
            plain(&md("<p>-1/-1 counters are back</p>")),
            "-1/-1 counters are back"
        );
        assert_eq!(plain(&md("<p>5 * cards</p>")), "5 * cards");
    }

    #[test]
    fn a_deck_or_card_block_makes_a_story_full() {
        assert!(has_block("```cards\nSol Ring\n```", "cards"));
        assert!(has_block("text\n\n```deck\nDeck\n1 Sol Ring\n```", "deck"));
        assert!(!has_block("```cards\nSol Ring\n```", "deck"));
        // An escaped run is ordinary text, no fence.
        assert!(!has_block("\\`\\`\\`deck escaped", "deck"));
    }

    #[test]
    fn the_wordpress_tail_is_cut() {
        assert_eq!(
            cut_wordpress_paragraph(
                "The story's own words.\n\nThe post First appeared first on Example."
            ),
            "The story's own words.\n"
        );
        assert_eq!(
            cut_wordpress_paragraph("The post First appeared first on Example."),
            ""
        );
        assert_eq!(cut_wordpress_paragraph("No tail here."), "No tail here.");
        assert_eq!(
            cut_wordpress_sentence("Words of the story. The post First appeared first on Example."),
            "Words of the story."
        );
        assert_eq!(cut_wordpress_sentence("No tail."), "No tail.");
        // A summary that ends in a question or an exclamation has no full stop there, and a
        // name with a stop in it is no obstacle.
        assert_eq!(
            cut_wordpress_sentence(
                "Is this the best deck? The post Best Deck appeared first on EDHREC."
            ),
            "Is this the best deck?"
        );
        assert_eq!(
            cut_wordpress_sentence("What a build! The post Wild Growth appeared first on EDHREC."),
            "What a build!"
        );
        assert_eq!(
            cut_wordpress_sentence("Words. The post Dr. Strange appeared first on EDHREC."),
            "Words."
        );
    }

    #[test]
    fn mana_symbols_replace_their_elements() {
        let got = md(r#"<p>This <i class="ms ms-cost ms-r">R</i> commander</p>"#);
        assert!(got.contains("This {R} commander"), "{got}");
        // tap and untap, the hybrids, and the span carrier.
        assert!(md(r#"<i class="ms ms-tap">t</i>"#).contains("{T}"));
        assert!(md(r#"<i class="ms ms-untap">u</i>"#).contains("{Q}"));
        assert!(md(r#"<i class="ms ms-wu">x</i>"#).contains("{W/U}"));
        assert!(md(r#"<i class="ms ms-2w">x</i>"#).contains("{2/W}"));
        assert!(md(r#"<i class="ms ms-wp">x</i>"#).contains("{W/P}"));
        assert!(md(r#"<span class="ms ms-g">g</span>"#).contains("{G}"));
        // cost, shadow, fw and any other class give nothing, and the element's own text goes.
        assert_eq!(
            md(r#"<i class="ms ms-cost ms-shadow ms-fw">gone</i>"#).trim(),
            ""
        );
        // An ordinary italic stays as it was.
        let got = md("<p><i>plain italics</i></p>");
        assert!(got.contains("plain italics"), "{got}");
    }

    #[test]
    fn curly_apostrophes_in_a_card_name_become_straight() {
        // The name of a card link, percent-encoded so it finds the card; the text stays as it is.
        let got = md("<a data-card-name=\"Toddler\u{2019}s Rage\">Toddler\u{2019}s Rage</a>");
        assert_eq!(got, "[Toddler\u{2019}s Rage](#card:Toddler%27s%20Rage)");
        // The same for the left quote, and for a `cards` block's names.
        let html = "<div class=\"edhrecp__cards\"><div class=\"edhrecp__card-container\" name=\"Toddler\u{2018}s Rage\"></div></div>";
        assert_eq!(md(html), "```cards\nToddler's Rage\n```");
        // And for the deck lines of EDHREC and of Star City Games, either quote.
        let cards = "[Commander]\n*1 Toddler\u{2018}s Rage\n[/Commander]";
        let html =
            format!("<span class=\"edhrecp__deck-s\" name=\"Red\" cards=\"{cards}\"></span>");
        let got = md(&html);
        assert!(got.contains("1 Toddler's Rage"), "{got:?}");
        let html = "<div class=\"scg-deck\"><h1 class=\"scg-deck__title\">Red</h1><div class=\"scg-deck-card\" data-count=\"1\" data-card-name=\"Toddler\u{2019}s Rage\" data-zone-name=\"Commander\"></div></div>";
        let got = md(html);
        assert!(got.contains("1 Toddler's Rage"), "{got:?}");
    }

    #[test]
    fn the_kept_picture_is_the_biggest_and_unthickened() {
        // A srcset: its widest candidate of at most 1600w, when wider than the src's own width;
        // 1024 is over 300, so its ending stays.
        let html = r#"<img width="100" height="56" src="https://h/uploads/x-100x56.jpg" srcset="https://h/uploads/x-100x56.jpg 100w, https://h/uploads/x-1024x576.jpg 1024w, https://h/uploads/x-2048x1152.jpg 2048w">"#;
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(
            got.text.trim(),
            format!(
                "![](/img/news/{})",
                picture_key("https://h/uploads/x-1024x576.jpg")
            )
        );
        assert_eq!(got.pictures, ["https://h/uploads/x-1024x576.jpg"]);
        // No srcset: the thumbnail ending comes off.
        let html = r#"<img width="150" height="150" src="https://h/uploads/x-150x150.jpg">"#;
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(
            got.text.trim(),
            format!("![](/img/news/{})", picture_key("https://h/uploads/x.jpg"))
        );
        // A candidate no wider than the src's own width: the src stays, its ending dropped.
        let html = r#"<img width="600" src="https://h/y-300x200.jpg" srcset="https://h/y-200x133.jpg 200w">"#;
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(got.pictures, ["https://h/y.jpg"]);
        // The first picture of pick still drops from the body's start.
        let html = "<p><img src=\"https://h/z-150x150.jpg\" alt=\"a\"></p><p>Body</p>";
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(got.pick, ["https://h/z.jpg"]);
        assert_eq!(
            drop_first_picture(&got.text, &picture_key("https://h/z.jpg")),
            "Body"
        );
    }

    #[test]
    fn a_picture_address_holding_a_comma_is_not_broken_apart() {
        // Substack and Cloudinary addresses hold commas: splitting the list at every comma
        // kept the tail of one and joined it to the story's address.
        let html = r#"<img src="https://x.substack.com/p/s.png" srcset="https://substackcdn.com/image/fetch/w_1456,c_limit,f_auto,q_auto:good,fl_progressive:steep/https%3A%2F%2Fs.png 1456w">"#;
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(got.pictures, ["https://x.substack.com/p/s.png"]);
        // A list written without a space after the comma still picks its widest.
        let html =
            r#"<img src="https://h/a.png" srcset="https://h/a.png 630w,https://h/b.png 1200w">"#;
        let got = convert(html, &base(), None).unwrap();
        assert_eq!(got.pictures, ["https://h/b.png"]);
    }

    #[test]
    fn empty_paragraphs_leave_no_gap() {
        assert_eq!(md("<p>One</p><p>&nbsp;</p><p>Two</p>"), "One\n\nTwo");
        assert_eq!(md("<p>One</p><p>   </p><p>Two</p>"), "One\n\nTwo");
        assert_eq!(md("<p>&nbsp;</p><p>One</p>"), "One");
        // A fence is left as it is, blank lines and all.
        let got = md("<pre><code>a\n\n\nb</code></pre>");
        assert!(got.contains("a\n\n\nb"), "{got:?}");
    }

    #[test]
    fn a_preformatted_box_keeps_its_lines() {
        // Some sites post decklists in a preformatted box: each line stands alone, and a
        // markdown paragraph would run them together.
        let got = md("<pre>4 Lightning Bolt\n4 Ragavan, Nimble Pilferer\n4 Llanowar Elves</pre>");
        assert!(
            got.contains(
                "```\n4 Lightning Bolt\n4 Ragavan, Nimble Pilferer\n4 Llanowar Elves\n```"
            ),
            "{got:?}"
        );
    }

    /// Every fence line of the story must start at its beginning: no word may sit before one.
    fn assert_fences_alone(got: &str) {
        for line in got.lines() {
            if line.contains("```") {
                assert!(
                    line.starts_with("```"),
                    "line mixes a fence with words: {line:?}"
                );
            }
        }
    }

    #[test]
    fn a_card_block_inside_italics_stands_on_its_own_lines() {
        let html = "<div dir=\"auto\"><em><div class=\"edhrecp__cards\"><div class=\"edhrecp__card-container\" name=\"Urza, Chief Artificer\"></div><div class=\"edhrecp__card-container\" name=\"Mirko, Obsessive Theorist\"></div></div></em></div>\n<div dir=\"auto\"><em>It was the last game of the night.</em></div>";
        let got = md(html);
        assert!(
            got.contains("```cards\nUrza, Chief Artificer\nMirko, Obsessive Theorist\n```"),
            "{got:?}"
        );
        assert_fences_alone(&got);
        // The italic after the block keeps its marks, outside any fence.
        let tail = &got[got.rfind("```").unwrap() + "```".len()..];
        assert!(
            tail.contains("*It was the last game of the night.*"),
            "{tail:?}"
        );
        assert!(!got.contains("*```"), "{got:?}");
    }

    #[test]
    fn a_deck_span_inside_strong_and_em_stands_alone() {
        let cards = "[Commander]\n*1 Rocco, Street Chef\n[/Commander]";
        let html = format!(
            r#"<p><strong><em><span class="edhrecp__deck-s" name="Red" cards="{cards}"></span></em></strong></p>"#
        );
        let got = md(&html);
        assert!(
            got.contains("```deck\nRed\nCommander\n1 Rocco, Street Chef\n```"),
            "{got:?}"
        );
        // The marks of strong and em are gone with the block inside them.
        assert!(!got.contains('*'), "{got:?}");
        assert_fences_alone(&got);
    }

    #[test]
    fn words_beside_a_card_row_stay_plain_and_off_the_fence_lines() {
        // A plain span around the row inside the em: any depth works.
        let html = r#"<em>Look: <span><div class="edhrecp__cards"><div class="edhrecp__card-container" name="Sol Ring"></div></div></span> nice</em>"#;
        let got = md(html);
        assert!(got.contains("Look:"), "{got:?}");
        assert!(got.contains("nice"), "{got:?}");
        assert!(got.contains("```cards\nSol Ring\n```"), "{got:?}");
        assert!(!got.contains('*'), "{got:?}");
        assert_fences_alone(&got);
        // The same with words right beside the block, no tag between them.
        let cards = "[Deck]\n*1 Sol Ring\n[/Deck]";
        let html = format!(
            r#"<p>Look: <span class="edhrecp__deck-s" name="" cards="{cards}"></span> nice</p>"#
        );
        let got = md(&html);
        assert!(got.contains("```deck\n\nDeck\n1 Sol Ring\n```"), "{got:?}");
        assert!(got.contains("Look:"), "{got:?}");
        assert!(got.contains("nice"), "{got:?}");
        assert_fences_alone(&got);
    }

    #[test]
    fn a_card_row_inside_a_link_stands_alone_and_drops_the_link() {
        let html = r#"<a href="https://example.com/page">See <div class="edhrecp__cards"><div class="edhrecp__card-container" name="Sol Ring"></div></div> here</a>"#;
        let got = md(html);
        assert!(got.contains("```cards\nSol Ring\n```"), "{got:?}");
        assert!(got.contains("See") && got.contains("here"), "{got:?}");
        assert!(!got.contains("example.com/page"), "{got:?}");
        assert_fences_alone(&got);
    }

    #[test]
    fn a_link_that_holds_blocks_keeps_their_words_apart() {
        // A block inside the link comes as lines of its own: deleting the line breaks ran
        // the words together, keeping them lets the split put a space between.
        let got =
            md(r#"<a href="https://example.com/page"><div>Deck tech</div><div>By Bob</div></a>"#);
        assert!(
            got.contains("[Deck tech By Bob](https://example.com/page)"),
            "{got}"
        );
    }

    #[test]
    fn inline_markup_without_a_block_is_unchanged() {
        assert!(md("<p><em>x</em></p>").contains("*x*"));
        assert!(md("<p><strong>x</strong></p>").contains("**x**"));
        assert!(md("<p><i>x</i></p>").contains("*x*"));
        assert!(md("<p><b>x</b></p>").contains("**x**"));
        assert!(md(r#"<i class="ms ms-cost ms-r">R</i>"#).contains("{R}"));
        assert!(
            md(r#"<a href="https://example.com/x">x</a>"#).contains("[x](https://example.com/x)")
        );
    }
}
