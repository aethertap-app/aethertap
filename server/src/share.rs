//! Sharing a deck as one line of text, the share code, and reading such a code back.
//!
//! The text code is the prefix `AETH1:` then base64url (no padding) of raw deflate of a compact
//! binary packing of the deck: the name and the author once, and for every card on the commander
//! and main boards the copies, the set code and the collector number. Only those two boards are
//! shared: side, maybe and tokens cards are not in the code at all. Nothing else: no card names,
//! no format version, no app version, no language, no art, no chats, no prints. The one deck fact
//! beyond the name and the author is the standard marker described below. An import resolves set
//! and number only, so a non-English printing arrives in English. Reading a code never contacts
//! the other person's server.
//!
//! The payload, before deflating, is a sequence of bytes. Lengths and counts are little endian;
//! every length is checked against what is left before it is read, counts are checked against
//! the entry limit as they grow, nothing is preallocated from a declared size, and after the
//! last card there is at most one byte, the standard marker:
//!
//! - name: varint byte length, then that many UTF-8 bytes.
//! - author: varint byte length, then that many UTF-8 bytes.
//! - groups: varint count of board groups, the boards holding at least one card, in the order
//!   commander, main, side, maybe, tokens. A code made now holds only commander and main; an
//!   older code may hold side, maybe and tokens groups too, and those cards are read and
//!   skipped: never imported and never counted.
//!
//! Per board group:
//! - board: u8: 0 commander, 1 main, 2 side, 3 maybe, 4 tokens.
//! - sets: varint count of set groups, the sets of this board in the order they first appear.
//!
//! Per set group:
//! - set: u8 byte length (1 to 8), then that many ASCII bytes.
//! - cards: varint count of cards in this set. The digit numbers come first in ascending numeric
//!   order and the string numbers after them as they came: similar bytes compress better, and
//!   card order in the code does not matter.
//!
//! Per card, one varint whose low two bits are flags and whose rest is the collector number:
//! - bit 0 (value 1): the quantity is not 1, and a quantity varint follows the card's number
//!   (for a string number, after its bytes). With the flag the quantity must be 2 to 999; 1 or
//!   anything out of range is refused.
//! - bit 1 (value 2): the number is a string: the varint's number part carries nothing, a u8
//!   byte length and that many bytes follow, and this is how "007", "M10-232" and
//!   "12\u{2605}" round trip exactly.
//! - otherwise the number is plain digits with no leading zero, and the varint is
//!   number * 4 + flags. A card with a digit number under 32 and quantity 1 therefore costs
//!   one byte.
//! - after the last card, at most one byte: the standard marker, value 1, written only for a
//!   deck whose format is standard. A code without it stays byte for byte as before; any other
//!   byte, or anything after the marker, is refused. A decoded marker makes the import take the
//!   format "standard"; without one the rule stays as it is, commander when there is a commander
//!   card, none otherwise.
//!
//! A varint is LEB128, at most ten bytes; the parser reads them with checked arithmetic.
//!
//! A code is untrusted input: its length, its decompressed size, its entry count, its quantities,
//! names and printing codes are all checked before anything is built from it, the parser never
//! panics on truncated, oversized or nonsense input, and every refusal is a plain message.
use std::io::{Read, Write};

use axum::Json;
use axum::extract::{Path, State};
use base64::Engine;
use serde::Deserialize;
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::decklist::{Board, Line};
use crate::decks;
use crate::error::{AppError, AppResult};
use crate::scryfall;
use crate::settings::{self, Setting};
use crate::time::now;

/// The prefix every share code carries; it alone says what a code is and which version it is.
pub const PREFIX: &str = "AETH1:";
/// The most a whole code may be, characters.
pub const CODE_MAX: usize = 64 * 1024;
/// The most a code may expand to while decompressing, bytes; a bomb stops here.
const DECOMP_MAX: usize = 256 * 1024;
/// The most an author name may be, the same bound a username carries.
const AUTHOR_MAX: usize = 32;
/// The format an imported deck gets when the code holds a commander: the one the app uses.
const COMMANDER_FORMAT: &str = "commander";
/// The format an imported deck gets when the code carries the standard marker.
const STANDARD_FORMAT: &str = "standard";
/// The refusal every parsing failure carries, whatever went wrong.
fn not_a_code() -> AppError {
    AppError::bad("That is not an Aethertap share code")
}

/// One card of a shared deck: where it sits, how many, and which printing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharedCard {
    pub board: Board,
    pub quantity: u32,
    pub set: String,
    pub number: String,
}

/// A deck as a share code holds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharedDeck {
    pub name: String,
    pub author: String,
    pub cards: Vec<SharedCard>,
    /// The code carries the standard marker: the deck's format is standard.
    pub standard: bool,
}

impl SharedDeck {
    /// The deck as lines Scryfall can resolve: set and number say which printing each card is, so
    /// no name is needed. The code carries no language, so a non-English printing resolves to its
    /// English one.
    fn lines(&self) -> Vec<Line> {
        self.cards
            .iter()
            .map(|c| Line {
                quantity: c.quantity,
                name: String::new(),
                set: Some(c.set.clone()),
                number: Some(c.number.clone()),
                lang: None,
                token: false,
                category: None,
                board: c.board,
                text: format!("{} {}", c.set.to_uppercase(), c.number),
            })
            .collect()
    }
}

/// The format an imported deck gets: standard when the code carries the standard marker,
/// commander when the code holds a card on the commander board, none otherwise.
pub fn import_format(deck: &SharedDeck) -> Option<&'static str> {
    if deck.standard {
        return Some(STANDARD_FORMAT);
    }
    deck.cards
        .iter()
        .any(|c| c.board == Board::Commander)
        .then_some(COMMANDER_FORMAT)
}

/// A set code before it is ever used to build a Scryfall address: letters and digits, 1 to 8.
fn set_ok(set: &str) -> bool {
    !set.is_empty() && set.len() <= 8 && set.chars().all(|c| c.is_ascii_alphanumeric())
}

/// A collector number before it is ever used to build a Scryfall address: the characters Scryfall
/// uses for them, 1 to 12.
fn number_ok(number: &str) -> bool {
    !number.is_empty()
        && number.len() <= 12
        && number
            .chars()
            .all(|c| c.is_alphanumeric() || "-\u{2605}\u{2020}*".contains(c))
}

/// Whether a collector number is plain digits with no leading zero, so the varint form round trips
/// it exactly.
fn plain_digits(number: &str) -> bool {
    !number.is_empty()
        && number.len() <= 12
        && number.bytes().all(|b| b.is_ascii_digit())
        && (number.len() == 1 || !number.starts_with('0'))
}

/// The sharer's name, held to what an Aethertap username can be.
fn check_author(author: &str) -> AppResult<()> {
    let ok = !author.is_empty()
        && author.chars().count() <= AUTHOR_MAX
        && author
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    if !ok {
        return Err(AppError::bad(
            "The code's author is not an Aethertap username",
        ));
    }
    Ok(())
}

/// Reads the payload without ever panicking or over-allocating: every read is checked against
/// what is left, every count is checked against the entry limit as it grows, and nothing is
/// preallocated from a declared size.
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, at: 0 }
    }
    fn take(&mut self, n: usize) -> AppResult<&'a [u8]> {
        let end = self.at.checked_add(n).ok_or_else(not_a_code)?;
        if end > self.bytes.len() {
            return Err(not_a_code());
        }
        let out = &self.bytes[self.at..end];
        self.at = end;
        Ok(out)
    }
    fn u8(&mut self) -> AppResult<u8> {
        Ok(self.take(1)?[0])
    }
    /// A length-delimited string with a varint length, for the name and the author.
    fn long_text(&mut self) -> AppResult<String> {
        let len = usize::try_from(self.varint()?).map_err(|_| not_a_code())?;
        String::from_utf8(self.take(len)?.to_vec()).map_err(|_| not_a_code())
    }
    /// A length-delimited string with a u8 length, for the set codes.
    fn text(&mut self) -> AppResult<String> {
        let len = usize::from(self.u8()?);
        String::from_utf8(self.take(len)?.to_vec()).map_err(|_| not_a_code())
    }
    /// A varint (LEB128): at most ten bytes, no overflow, the continuation bit must end.
    fn varint(&mut self) -> AppResult<u64> {
        let mut value: u64 = 0;
        for shift in (0..64).step_by(7) {
            let byte = self.u8()?;
            value = value
                .checked_add(
                    u64::from(byte & 0x7f)
                        .checked_shl(shift)
                        .ok_or_else(not_a_code)?,
                )
                .ok_or_else(not_a_code)?;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        Err(not_a_code())
    }
}

/// The binary packing of the module doc: names and author first, then the cards grouped by board
/// and set, each board and set written once. Every check the code is held to happens here, before
/// any of it can reach a Scryfall address.
fn parse(payload: &[u8]) -> AppResult<SharedDeck> {
    let mut r = Reader::new(payload);
    let name = decks::check_name(&r.long_text()?)?;
    let author = r.long_text()?;
    check_author(&author)?;
    let groups = r.varint()?;
    let mut cards: Vec<SharedCard> = Vec::new();
    // Every card read counts against the entry limit, including the cards of a board a code no
    // longer carries, so an old code cannot slip past the limit through a skipped board.
    let mut seen: usize = 0;
    for _ in 0..groups {
        let board = match r.u8()? {
            0 => Board::Commander,
            1 => Board::Main,
            2 => Board::Side,
            3 => Board::Maybe,
            4 => Board::Tokens,
            _ => return Err(not_a_code()),
        };
        // Only the commander and main boards are shared; an older code's other boards are read
        // and their cards skipped, kept nowhere and counted nowhere.
        let keep = matches!(board, Board::Commander | Board::Main);
        let sets = r.varint()?;
        for _ in 0..sets {
            let set = r.text()?;
            if !set_ok(&set) {
                return Err(AppError::bad("A card's set code is not right"));
            }
            let count = usize::try_from(r.varint()?).map_err(|_| not_a_code())?;
            // The entry limit is checked as the count is read, so a huge declared count is
            // refused before a single card of it is read.
            if seen.saturating_add(count) > decks::IMPORT_MAX_LINES {
                return Err(AppError::bad(format!(
                    "At most {} cards at once",
                    decks::IMPORT_MAX_LINES
                )));
            }
            for _ in 0..count {
                let v = r.varint()?;
                let flags = v & 3;
                // The number comes first, the quantity last, exactly as pack writes them.
                let number = if flags & 2 == 2 {
                    r.text()?
                } else {
                    (v >> 2).to_string()
                };
                if !number_ok(&number) {
                    return Err(AppError::bad("A card's collector number is not right"));
                }
                let quantity = if flags & 1 == 0 {
                    1
                } else {
                    // The flag means a quantity other than 1 follows; 1 with the flag, 0, or
                    // anything past 999 is refused.
                    let q = u32::try_from(r.varint()?)
                        .map_err(|_| AppError::bad("Quantity must be 1 to 999"))?;
                    if !(2..=999).contains(&q) {
                        return Err(AppError::bad("Quantity must be 1 to 999"));
                    }
                    q
                };
                seen += 1;
                if keep {
                    cards.push(SharedCard {
                        board,
                        quantity,
                        set: set.clone(),
                        number,
                    });
                }
            }
        }
    }
    // After the last card: at most the standard marker, one byte of value 1, and nothing else.
    let mut standard = false;
    match r.bytes.len() - r.at {
        0 => {}
        1 if r.bytes[r.at] == 1 => standard = true,
        _ => return Err(not_a_code()),
    }
    Ok(SharedDeck {
        name,
        author,
        cards,
        standard,
    })
}

fn put_long_text(out: &mut Vec<u8>, text: &str) -> AppResult<()> {
    let bytes = text.as_bytes();
    put_varint(out, u64::try_from(bytes.len()).map_err(|_| not_a_code())?);
    out.extend_from_slice(bytes);
    Ok(())
}
fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return;
        }
        byte |= 0x80;
        out.push(byte);
    }
}

/// A set group: one set of one board, with its cards.
struct SetGroup<'a> {
    set: String,
    cards: Vec<&'a SharedCard>,
}

/// A board group: one board with its set groups, in the order the sets first appear.
struct BoardGroup<'a> {
    board: Board,
    sets: Vec<SetGroup<'a>>,
}

/// The binary packing, as the module doc describes it: cards grouped by board in the app's order,
/// the commander and main boards only, then by set in the order the sets first appear, each board
/// and set written once. A standard deck's code ends with the one byte standard marker; any other
/// code ends with its last card, byte for byte as before.
pub fn pack(deck: &SharedDeck) -> AppResult<Vec<u8>> {
    let mut out = Vec::new();
    put_long_text(&mut out, &deck.name)?;
    put_long_text(&mut out, &deck.author)?;
    let mut boards: Vec<BoardGroup<'_>> = Vec::new();
    // Only the commander and main boards go into a code; a SharedDeck holding cards on any other
    // board shares those nowhere.
    for board in [Board::Commander, Board::Main] {
        let mut sets: Vec<SetGroup<'_>> = Vec::new();
        for card in &deck.cards {
            if card.board != board {
                continue;
            }
            match sets.iter_mut().find(|s| s.set == card.set) {
                Some(group) => group.cards.push(card),
                None => sets.push(SetGroup {
                    set: card.set.clone(),
                    cards: vec![card],
                }),
            }
        }
        if !sets.is_empty() {
            boards.push(BoardGroup { board, sets });
        }
    }
    put_varint(
        &mut out,
        u64::try_from(boards.len()).map_err(|_| not_a_code())?,
    );
    for group in boards {
        out.push(match group.board {
            Board::Commander => 0,
            Board::Main => 1,
            Board::Side => 2,
            Board::Maybe => 3,
            Board::Tokens => 4,
        });
        put_varint(
            &mut out,
            u64::try_from(group.sets.len()).map_err(|_| not_a_code())?,
        );
        for set in group.sets {
            out.push(u8::try_from(set.set.len()).map_err(|_| not_a_code())?);
            out.extend_from_slice(set.set.as_bytes());
            put_varint(
                &mut out,
                u64::try_from(set.cards.len()).map_err(|_| not_a_code())?,
            );
            // Digit numbers first, ascending; strings after them, as they came.
            let mut digits: Vec<(u64, &SharedCard)> = Vec::new();
            let mut strings: Vec<&SharedCard> = Vec::new();
            for card in set.cards {
                let value = plain_digits(&card.number)
                    .then(|| card.number.parse::<u64>().ok())
                    .flatten();
                match value {
                    Some(value) => digits.push((value, card)),
                    None => strings.push(card),
                }
            }
            digits.sort_by_key(|(value, _)| *value);
            for (value, card) in digits {
                let mut v = value.checked_mul(4).ok_or_else(not_a_code)?;
                if card.quantity != 1 {
                    v |= 1;
                }
                put_varint(&mut out, v);
                if card.quantity != 1 {
                    put_varint(&mut out, u64::from(card.quantity));
                }
            }
            for card in strings {
                let mut v = 2u64;
                if card.quantity != 1 {
                    v |= 1;
                }
                put_varint(&mut out, v);
                out.push(u8::try_from(card.number.len()).map_err(|_| not_a_code())?);
                out.extend_from_slice(card.number.as_bytes());
                if card.quantity != 1 {
                    put_varint(&mut out, u64::from(card.quantity));
                }
            }
        }
    }
    // The standard marker, and only it, may follow the last card.
    if deck.standard {
        out.push(1);
    }
    Ok(out)
}

/// The deck as the code holds it, for the sharer: the printing of every card on the commander and
/// main boards, the only boards a code carries.
pub fn build(deck: &decks::Deck, author: &str) -> AppResult<SharedDeck> {
    if deck.cards.len() > decks::IMPORT_MAX_LINES {
        return Err(AppError::bad(format!(
            "This deck is too large to share: at most {} cards",
            decks::IMPORT_MAX_LINES
        )));
    }
    let cards = deck
        .cards
        .iter()
        .filter(|c| matches!(c.board, Board::Commander | Board::Main))
        .map(|c| {
            let quantity = u32::try_from(c.quantity)
                .map_err(|_| AppError::Internal(format!("card quantity {}", c.quantity)))?;
            Ok(SharedCard {
                board: c.board,
                quantity,
                set: c.card.set.to_ascii_lowercase(),
                number: c.card.collector_number.clone(),
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok(SharedDeck {
        name: deck.name.clone(),
        author: author.to_owned(),
        cards,
        standard: deck.format.as_deref() == Some(STANDARD_FORMAT),
    })
}

/// The deflated payload: the packed bytes, deflated once. The text code is base64url of these
/// very bytes. Packed bytes are NOT this; the type keeps the two apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Deflated(Vec<u8>);

impl Deflated {
    /// The text code: the prefix, then base64url of these bytes.
    pub fn text_code(&self) -> String {
        format!(
            "{PREFIX}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&self.0)
        )
    }
    /// The deflated bytes themselves, without the prefix.
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
}

/// Deflates the packed bytes once; the text code is made from the result.
pub fn deflate(payload: &[u8]) -> AppResult<Deflated> {
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder
        .write_all(payload)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(Deflated(
        encoder
            .finish()
            .map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// Inflates under the cap, so a bomb stops at `DECOMP_MAX` without ever holding more than the
/// cap plus a read ahead.
fn inflate(raw: &[u8]) -> AppResult<Vec<u8>> {
    let mut plain = Vec::new();
    let mut decoder = flate2::read::DeflateDecoder::new(raw);
    decoder
        .by_ref()
        .take(DECOMP_MAX as u64 + 1)
        .read_to_end(&mut plain)
        .map_err(|_| not_a_code())?;
    if plain.len() > DECOMP_MAX {
        return Err(AppError::bad("That share code is too large"));
    }
    Ok(plain)
}

/// Reads a code back: whitespace never means anything in one, the prefix is checked, the payload
/// is base64url, then deflated under a cap so a bomb stops at `DECOMP_MAX`, then parsed and every
/// part checked. Nothing outside is contacted.
pub fn decode(code: &str) -> AppResult<SharedDeck> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() > CODE_MAX {
        return Err(AppError::bad("That share code is too large"));
    }
    let Some(payload) = code.strip_prefix(PREFIX) else {
        return Err(not_a_code());
    };
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .map_err(|_| not_a_code())?;
    parse(&inflate(&raw)?)
}

/// What sharing one deck answers: the code.
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct Share {
    /// The share code, one line of text.
    code: String,
}

/// Builds what the share answers: pack the deck, deflate it once, and make the code from those
/// deflated bytes.
pub fn build_share(deck: &SharedDeck) -> AppResult<Share> {
    let deflated = deflate(&pack(deck)?)?;
    Ok(Share {
        code: deflated.text_code(),
    })
}

/// The share of one deck, only the owner's own: another user's id answers exactly like an id that
/// does not exist.
#[utoipa::path(
    get,
    path = "/api/decks/{id}/share",
    params(("id" = i64, Path)),
    responses((status = OK, body = Share))
)]
pub async fn share(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Path(id): Path<i64>,
) -> AppResult<Json<Share>> {
    // load answers 404 unless the deck is the session user's own.
    let deck = decks::load(&state, session.user_id, id).await?;
    // The code carries the deck's author, who need not be the sharer.
    Ok(Json(build_share(&build(&deck, &deck.author)?)?))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CodeIn {
    /// The share code, as pasted.
    code: String,
}

/// What reading a pasted code says it holds. Nothing is written and nothing outside is called.
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct Inspected {
    name: String,
    author: String,
    /// How many cards the code holds: the sum of the copies on the commander and main boards. An
    /// older code's side, maybe and tokens cards are skipped and not counted.
    cards: usize,
}

/// Reads a pasted code and says what it holds.
#[utoipa::path(
    post,
    path = "/api/share/inspect",
    request_body = CodeIn,
    responses((status = OK, body = Inspected))
)]
pub async fn inspect(Json(body): Json<CodeIn>) -> AppResult<Json<Inspected>> {
    let deck = decode(&body.code)?;
    Ok(Json(Inspected {
        name: deck.name.clone(),
        author: deck.author.clone(),
        cards: deck.cards.iter().map(|c| c.quantity as usize).sum(),
    }))
}

/// Imports a pasted code: resolves the cards on Scryfall, then makes a new deck for the session
/// user with that name, the format `import_format` says and the code's author, kept unless it is
/// the importer's own name, the cards on their boards, in one transaction. Cards that cannot be
/// matched are kept as deck misses so none is lost silently.
/// When Scryfall cannot be reached nothing is written. The tokens the cards make are added the
/// way a pasted deck list adds them, and only when the user's automatic tokens setting is on; a
/// token failure after the deck is saved does not lose the deck.
#[utoipa::path(
    post,
    path = "/api/share/import",
    request_body = CodeIn,
    responses((status = OK, body = decks::Deck))
)]
pub async fn import(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(body): Json<CodeIn>,
) -> AppResult<Json<decks::Deck>> {
    let shared = decode(&body.code)?;
    let lines = shared.lines();
    // Resolved before any write, so when Scryfall cannot be reached no deck is made.
    let resolved = scryfall::resolve(&state.outside, &lines).await?;
    let auto_tokens = settings::load(&state.db)
        .await?
        .get(Setting::AutoTokens.key())
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let mut makers = Vec::new();
    let mut matched = Vec::new();
    let mut misses: Vec<(String, String)> = Vec::new();
    for (line, outcome) in lines.iter().zip(resolved) {
        match outcome {
            // A code carries the commander and main boards only, so every card can make a token.
            Ok(card) => {
                matched.push((line, line.board, scryfall::keep(&state.db, &card).await?));
                if auto_tokens {
                    makers.push(card);
                }
            }
            Err(reason) => misses.push((line.text.clone(), reason)),
        }
    }
    let username = sqlx::query_scalar!("SELECT username FROM users WHERE id = ?", session.user_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::Unauthorized)?;
    let mut tx = crate::db::begin(&state.db).await?;
    let at = now();
    let id = sqlx::query_scalar!(
        r#"INSERT INTO decks (name, format, user_id, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id AS "id!""#,
        shared.name,
        import_format(&shared),
        session.user_id,
        // The code's author, kept unless it is the importer's own name: two names differing only
        // in case are one name, and the owner's own author is stored as nothing.
        if shared.author.eq_ignore_ascii_case(&username) {
            None
        } else {
            Some(shared.author.as_str())
        },
        at,
        at
    )
    .fetch_one(&mut *tx)
    .await?;
    decks::add_lines(&mut tx, id, matched, misses).await?;
    tx.commit().await?;
    // The cards are saved; failing to add tokens now must not fail the request, a retry would
    // double their quantities. The deck's Tokens button is the way to fetch them again.
    if let Err(e) = decks::add_tokens(&state, id, &makers).await {
        tracing::warn!("deck {id}: tokens after share import: {e}");
    }
    Ok(Json(decks::load(&state, session.user_id, id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(board: Board, q: u32, s: &str, n: &str) -> SharedCard {
        SharedCard {
            board,
            quantity: q,
            set: s.to_owned(),
            number: n.to_owned(),
        }
    }

    fn deck(cards: Vec<SharedCard>) -> SharedDeck {
        SharedDeck {
            name: "Krenko thing".to_owned(),
            author: "wise_guy".to_owned(),
            cards,
            standard: false,
        }
    }

    /// The cards in the code's canonical order: boards in the app's order, sets in the order they
    /// first appear on that board, digit numbers ascending and strings after them.
    fn canonical(cards: &[SharedCard]) -> Vec<SharedCard> {
        let mut out = Vec::new();
        for board in Board::ALL {
            let mut sets: Vec<&str> = Vec::new();
            for card in cards {
                if card.board == board && !sets.contains(&card.set.as_str()) {
                    sets.push(&card.set);
                }
            }
            for set in sets {
                let in_set: Vec<&SharedCard> = cards
                    .iter()
                    .filter(|c| c.board == board && c.set == set)
                    .collect();
                let mut digits: Vec<(u64, &SharedCard)> = in_set
                    .iter()
                    .copied()
                    .filter(|c| plain_digits(&c.number))
                    .filter_map(|c| c.number.parse::<u64>().ok().map(|v| (v, c)))
                    .collect();
                digits.sort_by_key(|(v, _)| *v);
                out.extend(digits.into_iter().map(|(_, c)| c.clone()));
                out.extend(
                    in_set
                        .into_iter()
                        .filter(|c| !plain_digits(&c.number))
                        .cloned(),
                );
            }
        }
        out
    }

    /// pack, deflate once, the text code, then back: the round trip every test leans on.
    fn roundtrip(d: &SharedDeck) -> AppResult<SharedDeck> {
        decode(&deflate(&pack(d)?)?.text_code())
    }
    /// The text code of arbitrary raw bytes, deflated the way every code is.
    fn code_of(raw: &[u8]) -> AppResult<String> {
        deflate(raw).map(|d| d.text_code())
    }

    #[test]
    fn codes_start_aeth1_and_another_prefix_is_refused() {
        let original = deck(vec![card(Board::Main, 4, "sta", "13")]);
        let code = deflate(&pack(&original).unwrap()).unwrap().text_code();
        assert!(code.starts_with("AETH1:"));
        assert!(decode(&code).is_ok());
        assert!(decode(&code.replacen(PREFIX, "AETH2:", 1)).is_err());
    }

    #[test]
    fn a_round_trip_keeps_the_commander_and_main_and_drops_the_rest() {
        // Only the commander and main boards are in the code; side, maybe and tokens cards are
        // dropped on the way out and never come back.
        let original = deck(vec![
            card(Board::Commander, 1, "c19", "221"),
            card(Board::Main, 4, "sta", "13"),
            card(Board::Main, 1, "c19", "221"),
            card(Board::Side, 2, "plst", "M10-232"),
            card(Board::Maybe, 1, "c21", "221"),
            card(Board::Tokens, 3, "c19", "255"),
        ]);
        let read = roundtrip(&original).unwrap();
        assert_eq!(
            read,
            deck(canonical(&[
                card(Board::Commander, 1, "c19", "221"),
                card(Board::Main, 4, "sta", "13"),
                card(Board::Main, 1, "c19", "221"),
            ]))
        );
        assert_eq!(read.name, "Krenko thing");
        assert_eq!(read.author, "wise_guy");
    }

    #[test]
    fn awkward_collector_numbers_and_quantities_round_trip() {
        let original = deck(vec![
            card(Board::Main, 1, "c19", "007"),
            card(Board::Main, 2, "c19", "M10-232"),
            card(Board::Main, 3, "c19", "12\u{2605}"),
            card(Board::Main, 999, "c19", "1"),
            card(Board::Main, 255, "c19", "0"),
            card(Board::Main, 256, "c19", "999999999999"),
            card(Board::Main, 4, "sta", "11ab"),
            card(Board::Main, 5, "neo", "12\u{2020}"),
            card(Board::Main, 7, "c19", "13*"),
        ]);
        // Read back in the code's order: digit numbers ascending, strings after them.
        assert_eq!(
            roundtrip(&original).unwrap(),
            deck(canonical(&original.cards))
        );
    }

    #[test]
    fn a_quantity_one_card_with_a_small_number_costs_one_byte() {
        let size = |q: u32, n: &str| {
            pack(&deck(vec![card(Board::Main, q, "c19", n)]))
                .unwrap()
                .len()
        };
        // A digit number under 32 with quantity 1 is a single byte: number * 4 + flags.
        assert_eq!(size(1, "1"), size(1, "31"));
        // At 32 the number varint needs a second byte.
        assert_eq!(size(1, "32"), size(1, "31") + 1);
        // A quantity that is not 1 adds its own varint, last; one byte until 127, two above.
        assert_eq!(size(2, "31"), size(1, "31") + 1);
        assert_eq!(size(127, "31"), size(1, "31") + 1);
        assert_eq!(size(255, "31"), size(1, "31") + 2);
        assert_eq!(size(256, "31"), size(1, "31") + 2);
    }

    #[test]
    fn truncation_at_every_length_is_an_error_and_never_a_panic() {
        let cards: Vec<SharedCard> = (0..40)
            .map(|i| card(Board::Main, 1 + (i % 3), "c19", &format!("{}", i * 7 % 300)))
            .collect();
        let payload = pack(&deck(cards)).unwrap();
        for end in 0..payload.len() {
            let code = code_of(&payload[..end]).unwrap();
            assert!(
                decode(&code).is_err(),
                "truncation at {end} of {} bytes was accepted",
                payload.len()
            );
        }
    }

    #[test]
    fn trailing_bytes_are_refused() {
        let payload = pack(&deck(vec![card(Board::Main, 1, "c19", "221")])).unwrap();
        // Any byte but the standard marker, and anything after the marker, is refused.
        let tails: [&[u8]; 5] = [&[0], &[2], &[1, 0], &[1, 1], &[0, 0]];
        for tail in tails {
            let mut with_tail = payload.clone();
            with_tail.extend_from_slice(tail);
            assert!(
                decode(&code_of(&with_tail).unwrap()).is_err(),
                "tail {tail:?}"
            );
        }
    }
    #[test]
    fn the_standard_marker_is_one_byte_one_and_only_for_standard_decks() {
        let plain = deck(vec![card(Board::Main, 1, "c19", "221")]);
        let packed = pack(&plain).unwrap();
        let mut standard = plain.clone();
        standard.standard = true;
        // A non-standard code stays byte for byte as before; the standard one is it plus the
        // single marker byte after the last card.
        let mut marked = packed.clone();
        marked.push(1);
        assert_eq!(pack(&standard).unwrap(), marked);
        // The marker decodes back to the standard flag; without it the flag stays false.
        assert!(roundtrip(&standard).unwrap().standard);
        assert!(!roundtrip(&plain).unwrap().standard);
    }
    #[test]
    fn an_old_code_with_side_maybe_and_tokens_boards_still_decodes_with_those_cards_skipped() {
        // The packing an older Aethertap wrote: every board beside commander and main.
        let mut raw = Vec::new();
        put_long_text(&mut raw, "Old thing").unwrap();
        put_long_text(&mut raw, "wise_guy").unwrap();
        put_varint(&mut raw, 5);
        for (board, set, number, quantity) in [
            (0u8, "c19", "221", 1u32),
            (1, "sta", "13", 4),
            (2, "plst", "232", 2),
            (3, "c21", "221", 1),
            (4, "c19", "255", 3),
        ] {
            raw.push(board);
            put_varint(&mut raw, 1); // one set
            raw.push(u8::try_from(set.len()).unwrap());
            raw.extend_from_slice(set.as_bytes());
            put_varint(&mut raw, 1); // one card
            let mut v = number.parse::<u64>().unwrap() * 4;
            if quantity != 1 {
                v |= 1;
            }
            put_varint(&mut raw, v);
            if quantity != 1 {
                put_varint(&mut raw, u64::from(quantity));
            }
        }
        let read = parse(&raw).unwrap();
        assert_eq!(read.name, "Old thing");
        assert!(!read.standard);
        // Only the commander and main cards survive; the rest are skipped, not kept.
        assert_eq!(
            read.cards,
            vec![
                card(Board::Commander, 1, "c19", "221"),
                card(Board::Main, 4, "sta", "13"),
            ]
        );
    }

    #[test]
    fn huge_declared_counts_are_refused_without_reading_them() {
        // A valid head: the name and the author, varint lengths.
        let mut head = Vec::new();
        put_varint(&mut head, 4);
        head.extend_from_slice(b"test");
        put_varint(&mut head, 4);
        head.extend_from_slice(b"wise");
        // A board group count far past any deck.
        let mut many_groups = head.clone();
        put_varint(&mut many_groups, 65535);
        assert!(decode(&code_of(&many_groups).unwrap()).is_err());
        // One board, but a set group count far past the entry limit.
        let mut one_board = head.clone();
        put_varint(&mut one_board, 1);
        one_board.push(0);
        put_varint(&mut one_board, 65535);
        assert!(decode(&code_of(&one_board).unwrap()).is_err());
        // One set, but a card count past the entry limit.
        let mut one_set = one_board.clone();
        put_varint(&mut one_set, 1);
        one_set.push(3);
        one_set.extend_from_slice(b"c19");
        put_varint(&mut one_set, 65535);
        assert!(decode(&code_of(&one_set).unwrap()).is_err());
    }

    #[test]
    fn an_unknown_board_is_refused() {
        let mut payload = Vec::new();
        put_varint(&mut payload, 4);
        payload.extend_from_slice(b"test");
        put_varint(&mut payload, 4);
        payload.extend_from_slice(b"wise");
        put_varint(&mut payload, 1);
        payload.push(9);
        put_varint(&mut payload, 0);
        assert!(decode(&code_of(&payload).unwrap()).is_err());
    }

    #[test]
    fn bad_sets_numbers_and_quantities_are_refused() {
        for (bad, what) in [
            (card(Board::Main, 1, "", "221"), "set"),
            (card(Board::Main, 1, "c19;rm", "221"), "set"),
            (card(Board::Main, 1, "c19", ""), "number"),
            (card(Board::Main, 1, "c19", "2 2 1"), "number"),
            (card(Board::Main, 0, "c19", "221"), "quantity"),
            (card(Board::Main, 1000, "c19", "221"), "quantity"),
        ] {
            let err = roundtrip(&deck(vec![bad])).unwrap_err();
            assert!(
                err.to_string().to_lowercase().contains(what),
                "{what}: {err}"
            );
        }
    }

    #[test]
    fn names_and_authors_are_checked() {
        let mut d = deck(vec![]);
        d.name = "  ".to_owned();
        assert!(roundtrip(&d).is_err());
        let mut d = deck(vec![]);
        d.author = "has space".to_owned();
        assert!(roundtrip(&d).is_err());
        let mut d = deck(vec![]);
        d.author = "x".repeat(33);
        assert!(roundtrip(&d).is_err());
        let many = (0..=decks::IMPORT_MAX_LINES)
            .map(|_| card(Board::Main, 1, "c19", "221"))
            .collect();
        assert!(roundtrip(&deck(many)).is_err());
    }

    #[test]
    fn the_import_format_is_standard_with_the_marker_commander_with_a_commander_otherwise_none() {
        assert_eq!(
            import_format(&deck(vec![card(Board::Main, 1, "c19", "221")])),
            None
        );
        assert_eq!(
            import_format(&deck(vec![
                card(Board::Main, 1, "c19", "221"),
                card(Board::Commander, 1, "c19", "222")
            ])),
            Some("commander")
        );
        // The marker wins: a standard deck imports as standard, with a commander card or not.
        let mut standard = deck(vec![
            card(Board::Main, 1, "c19", "221"),
            card(Board::Commander, 1, "c19", "222"),
        ]);
        standard.standard = true;
        assert_eq!(import_format(&standard), Some("standard"));
    }

    #[test]
    fn the_share_builds_the_code_from_the_deflated_bytes() {
        // Through the function the route itself calls: the code round trips, and it is made from
        // the deflated bytes.
        let original = deck(vec![
            card(Board::Commander, 1, "c19", "221"),
            card(Board::Main, 4, "sta", "13"),
        ]);
        let share = build_share(&original).unwrap();
        assert_eq!(decode(&share.code).unwrap(), original);
        let deflated = deflate(&pack(&original).unwrap()).unwrap();
        let from_text = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(share.code.strip_prefix(PREFIX).unwrap())
            .unwrap();
        assert_eq!(deflated.bytes(), from_text);
    }

    #[test]
    fn a_hundred_cards_fit_one_code() {
        // A realistic deck, worked out without randomness: many set codes, unrelated collector
        // numbers, quantities of 4 every fifth card, a few on the commander board.
        const SETS: [&str; 12] = [
            "c19", "sta", "neo", "one", "dmc", "mid", "chk", "war", "40k", "sld", "und", "hop",
        ];
        const NUMBERS: [&str; 16] = [
            "1", "7", "13", "23", "42", "87", "101", "123", "141", "193", "221", "237", "255",
            "283", "M10-232", "11ab",
        ];
        let cards: Vec<SharedCard> = (0..100)
            .map(|i| {
                let board = if i % 23 == 5 {
                    Board::Commander
                } else {
                    Board::Main
                };
                card(
                    board,
                    if i % 5 == 0 { 4 } else { 1 },
                    SETS[i % SETS.len()],
                    NUMBERS[(i * 7 + 3) % NUMBERS.len()],
                )
            })
            .collect();
        let original = deck(cards);
        let deflated = deflate(&pack(&original).unwrap()).unwrap();
        let code = deflated.text_code();
        println!("100 card deck: text code is {} characters", code.len());
        let read = decode(&code).unwrap();
        assert_eq!(read.cards.len(), 100);
        // Read back in the code's canonical order, every card kept.
        assert_eq!(read, deck(canonical(&original.cards)));
    }
}
