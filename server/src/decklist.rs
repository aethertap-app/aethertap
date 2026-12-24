//! Reads a pasted deck list into lines. Nothing is dropped: a line that cannot be read is returned
//! with the reason.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Board {
    Commander,
    Main,
    Side,
    Maybe,
    Tokens,
}

impl Board {
    pub const ALL: [Self; 5] = [
        Self::Commander,
        Self::Main,
        Self::Side,
        Self::Maybe,
        Self::Tokens,
    ];

    pub const fn key(self) -> &'static str {
        match self {
            Self::Commander => "commander",
            Self::Main => "main",
            Self::Side => "side",
            Self::Maybe => "maybe",
            Self::Tokens => "tokens",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|b| b.key() == key)
    }

    /// The board a section header names, such as "Commander" or "// Sideboard".
    fn from_header(text: &str) -> Option<Self> {
        let t = text
            .trim()
            .trim_start_matches(['/', '#'])
            .trim()
            .trim_end_matches(':')
            .to_ascii_lowercase();
        let t = t.split_whitespace().next().unwrap_or_default();
        match t {
            "commander" | "commanders" => Some(Self::Commander),
            "deck" | "main" | "mainboard" | "maindeck" => Some(Self::Main),
            "sideboard" | "side" | "companion" => Some(Self::Side),
            "maybeboard" | "maybe" | "considering" => Some(Self::Maybe),
            "tokens" | "token" => Some(Self::Tokens),
            _ => None,
        }
    }
}

/// Languages Scryfall knows, by its own codes.
const LANGUAGES: &[&str] = &[
    "en", "es", "fr", "de", "it", "pt", "ja", "ko", "ru", "zhs", "zht",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub quantity: u32,
    pub name: String,
    pub set: Option<String>,
    pub number: Option<String>,
    pub lang: Option<String>,
    pub token: bool,
    pub category: Option<String>,
    pub board: Board,
    /// The text as pasted, kept for a line that later fails to match.
    pub text: String,
}

impl Line {
    /// One copy of a card known only by its name.
    pub(crate) fn named(name: &str, board: Board) -> Self {
        Self {
            quantity: 1,
            name: name.to_owned(),
            set: None,
            number: None,
            lang: None,
            token: false,
            category: None,
            board,
            text: name.to_owned(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unreadable {
    pub text: String,
    pub reason: String,
}

#[derive(Debug, Default)]
pub struct Parsed {
    pub lines: Vec<Line>,
    pub unreadable: Vec<Unreadable>,
}

pub fn parse(text: &str) -> Parsed {
    let mut out = Parsed::default();
    let mut board = Board::Main;
    let (mut blank, mut last_block, mut last_block_is_header) = (false, 0, false);
    // Only a Commander or Main header names the boards of this list. A SIDEBOARD:, Maybeboard or
    // Tokens header does not rule out the trailing commanders: Moxfield's Plain Text export may
    // have a `SIDEBOARD:` block before them.
    let mut main_or_commander_seen = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            blank = true;
            continue;
        }
        if blank {
            last_block = out.lines.len();
            last_block_is_header = false;
            blank = false;
        }
        let headerish = !line.starts_with(|c: char| c.is_ascii_digit());
        if headerish && let Some(b) = Board::from_header(line) {
            board = b;
            if matches!(b, Board::Commander | Board::Main) {
                main_or_commander_seen = true;
            }
            // A header starts a new block, so the trailing lone-card rule cannot claim it.
            last_block = out.lines.len();
            last_block_is_header = true;
            continue;
        }
        if line.starts_with("//") || line.starts_with('#') {
            continue;
        }
        match parse_line(line, board) {
            Ok(l) => out.lines.push(l),
            Err(reason) => out.unreadable.push(Unreadable {
                text: line.to_owned(),
                reason,
            }),
        }
    }
    // A last block of one or two single, non-token card lines is the commander, or two partners,
    // when no Commander or Main header was seen and the block does not start with a header.
    let tail = &mut out.lines[last_block..];
    if !main_or_commander_seen
        && last_block > 0
        && !last_block_is_header
        && (1..=2).contains(&tail.len())
        && tail.iter().all(|l| l.quantity == 1 && !l.token)
    {
        for l in tail {
            l.board = Board::Commander;
        }
    }
    out
}

fn parse_line(line: &str, board: Board) -> Result<Line, String> {
    let mut rest = line.to_owned();

    // Quantity: "1x Name", "1 Name", or none.
    let mut quantity = 1;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    if !digits.is_empty() {
        let after = &rest[digits.len()..];
        let after = after.strip_prefix(['x', 'X']).unwrap_or(after);
        if after.trim().is_empty() {
            return Err("No card name".into());
        }
        if after.starts_with(char::is_whitespace) {
            quantity = digits
                .parse::<u32>()
                .map_err(|_| "Quantity too large".to_owned())?;
            rest = after.trim_start().to_owned();
        }
    }
    if quantity == 0 || quantity > 999 {
        return Err("Quantity must be 1 to 999".into());
    }

    // Foil and etched markers from exports carry no meaning for a proxy.
    for marker in ["*F*", "*E*", "*f*", "*e*"] {
        rest = rest.replace(marker, "");
    }

    // Language clause at the end: lang:fr, language:fr, l:fr.
    let mut lang = None;
    if let Some((before, code)) = rest.rsplit_once(char::is_whitespace) {
        let lower = code.to_ascii_lowercase();
        let value = ["language:", "lang:", "l:"]
            .iter()
            .find_map(|p| lower.strip_prefix(p));
        if let Some(v) = value {
            let v = match v {
                "jp" => "ja",
                "kr" => "ko",
                other => other,
            };
            if !LANGUAGES.contains(&v) {
                return Err(format!("Unknown language {v}"));
            }
            lang = Some(v.to_owned());
            rest = before.trim_end().to_owned();
        }
    }

    // A trailing [Category] after a set and number, or after the name.
    let mut category = None;
    if rest.ends_with(']')
        && let Some(open) = rest.rfind('[')
    {
        let inner = rest[open + 1..rest.len() - 1].trim().to_owned();
        let before = rest[..open].trim_end();
        // "[c19] {221}" is a set, not a category: only take it when it is not followed by a number.
        if !inner.is_empty() && !before.is_empty() {
            category = Some(inner);
            rest = before.to_owned();
        }
    }

    // Set and collector number: "(C19) 221" or "[c19] {221}".
    let (mut set, mut number) = (None, None);
    if let Some((name, s, n)) = split_printing(&rest) {
        set = Some(s.to_ascii_lowercase());
        number = n;
        rest = name;
    }

    let mut token = false;
    if let Some(name) = rest.strip_prefix("t:").or_else(|| rest.strip_prefix("T:")) {
        token = true;
        rest = name.trim().to_owned();
    }

    let name = rest.trim().to_owned();
    if name.is_empty() {
        return Err("No card name".into());
    }
    let board = if token { Board::Tokens } else { board };
    Ok(Line {
        quantity,
        name,
        set,
        number,
        lang,
        token,
        category,
        board,
        text: line.to_owned(),
    })
}

/// Splits "Name (SET) 123" or "Name [set] {123}" into its parts. The number may be absent.
fn split_printing(s: &str) -> Option<(String, String, Option<String>)> {
    let set_ok = |set: &str| {
        !set.is_empty() && set.len() <= 8 && set.chars().all(|c| c.is_ascii_alphanumeric())
    };
    let number_ok = |n: &str| {
        !n.is_empty()
            && n.len() <= 12
            && n.chars().all(|c| c.is_alphanumeric() || "-★†*".contains(c))
    };
    for (open, close) in [('(', ')'), ('[', ']')] {
        let Some(start) = s.rfind(open) else { continue };
        let Some(len) = s[start..].find(close) else {
            continue;
        };
        let set = &s[start + 1..start + len];
        if !set_ok(set) {
            continue;
        }
        let name = s[..start].trim_end().to_owned();
        let after = s[start + len + 1..].trim();
        let after = after.trim_start_matches('{').trim_end_matches('}').trim();
        if after.is_empty() {
            return Some((name, set.to_owned(), None));
        }
        if number_ok(after) {
            return Some((name, set.to_owned(), Some(after.to_owned())));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(text: &str) -> Line {
        let p = parse(text);
        assert!(p.unreadable.is_empty(), "{:?}", p.unreadable);
        assert_eq!(p.lines.len(), 1, "{:?}", p.lines);
        p.lines.into_iter().next().unwrap()
    }

    #[test]
    fn quantities() {
        assert_eq!(one("1x Sol Ring").quantity, 1);
        assert_eq!(one("4 Lightning Bolt").quantity, 4);
        assert_eq!(one("20X Plains").quantity, 20);
        let l = one("Sol Ring");
        assert_eq!((l.quantity, l.name.as_str()), (1, "Sol Ring"));
        // A name that starts with a number is a name.
        assert_eq!(one("1 1996 World Champion").name, "1996 World Champion");
    }

    #[test]
    fn printings_both_ways() {
        let a = one("1x Sol Ring (C19) 221");
        assert_eq!(
            (a.name.as_str(), a.set.as_deref(), a.number.as_deref()),
            ("Sol Ring", Some("c19"), Some("221"))
        );
        let b = one("1x Sol Ring [c19] {221}");
        assert_eq!(
            (b.name.as_str(), b.set.as_deref(), b.number.as_deref()),
            ("Sol Ring", Some("c19"), Some("221"))
        );
        let c = one("1 Plains (PLST) M10-232");
        assert_eq!(c.number.as_deref(), Some("M10-232"));
        let d = one("1 Brainstorm (STA) 13");
        assert_eq!(d.set.as_deref(), Some("sta"));
    }

    #[test]
    fn languages() {
        assert_eq!(one("1x Sol Ring lang:fr").lang.as_deref(), Some("fr"));
        assert_eq!(one("1x Sol Ring language:de").lang.as_deref(), Some("de"));
        let l = one("1x Sol Ring (c19) 221 l:jp");
        assert_eq!(
            (l.lang.as_deref(), l.set.as_deref(), l.number.as_deref()),
            (Some("ja"), Some("c19"), Some("221"))
        );
        assert_eq!(one("1 Bolt l:kr").lang.as_deref(), Some("ko"));
        let bad = parse("1 Bolt lang:xx");
        assert_eq!(bad.unreadable.len(), 1);
    }

    #[test]
    fn tokens_and_categories() {
        let t = one("1x t:Treasure");
        assert!(t.token);
        assert_eq!((t.name.as_str(), t.board), ("Treasure", Board::Tokens));
        let c = one("1x Swords to Plowshares (STA) 10 [Removal]");
        assert_eq!(
            (c.category.as_deref(), c.set.as_deref()),
            (Some("Removal"), Some("sta"))
        );
        let d = one("1 Rhystic Study [Draw]");
        assert_eq!(
            (d.name.as_str(), d.category.as_deref()),
            ("Rhystic Study", Some("Draw"))
        );
    }

    #[test]
    fn sections_pick_the_board() {
        let p = parse(
            "Commander\n1x Krenko, Mob Boss\n\nDeck\n1x Sol Ring\n\nSideboard\n1x Pyroblast\n// Maybeboard\n1 Goblin Guide",
        );
        let boards: Vec<_> = p.lines.iter().map(|l| (l.name.as_str(), l.board)).collect();
        assert_eq!(
            boards,
            vec![
                ("Krenko, Mob Boss", Board::Commander),
                ("Sol Ring", Board::Main),
                ("Pyroblast", Board::Side),
                ("Goblin Guide", Board::Maybe),
            ]
        );
    }

    #[test]
    fn a_last_lone_card_is_the_commander() {
        let p = parse("1 Sol Ring\n26 Swamp\n\n1 Venom, King in Black\n");
        let boards: Vec<_> = p.lines.iter().map(|l| l.board).collect();
        assert_eq!(boards, vec![Board::Main, Board::Main, Board::Commander]);
        // With headers, or a longer last block, the headers and blocks say it all.
        let p = parse("Deck\n1 Sol Ring\n\n1 Krenko, Mob Boss");
        assert_eq!(p.lines[1].board, Board::Main);
        let p = parse("1 Sol Ring\n\n1 A\n1 B\n1 C");
        assert!(p.lines.iter().all(|l| l.board == Board::Main));
    }

    #[test]
    fn plain_text_export_with_sideboard_before_commanders() {
        let p = parse(
            "1 Ancient Bronze Dragon (SLD) 2487 *F*\n1 April O'Neil, Human Element (TMC) 107\n1 Arcane Signet (TMC) 105\n\nSIDEBOARD:\n1 April O'Neil, Live on the Scene (TMC) 9\n1 Biogenic Ooze (TMC) 49\n1 Ignis Scientia (FIN) 227\n1 Tempestra, Dame of Games (TMC) 27\n\n1 Donatello, the Brains (TMC) 2\n1 Leonardo, the Balance (TMC) 1",
        );
        assert!(p.unreadable.is_empty(), "{:?}", p.unreadable);
        let boards: Vec<_> = p.lines.iter().map(|l| (l.name.as_str(), l.board)).collect();
        assert_eq!(
            boards,
            vec![
                ("Ancient Bronze Dragon", Board::Main),
                ("April O'Neil, Human Element", Board::Main),
                ("Arcane Signet", Board::Main),
                ("April O'Neil, Live on the Scene", Board::Side),
                ("Biogenic Ooze", Board::Side),
                ("Ignis Scientia", Board::Side),
                ("Tempestra, Dame of Games", Board::Side),
                ("Donatello, the Brains", Board::Commander),
                ("Leonardo, the Balance", Board::Commander),
            ]
        );
    }

    #[test]
    fn plain_text_export_without_set_codes() {
        let p = parse(
            "1 Ancient Bronze Dragon\n1 Wolverine, Claws Out\n\nSIDEBOARD:\n1 April O'Neil, Live on the Scene\n1 Biogenic Ooze\n1 Ignis Scientia\n1 Tempestra, Dame of Games\n\n1 Donatello, the Brains\n1 Leonardo, the Balance\n",
        );
        assert!(p.unreadable.is_empty(), "{:?}", p.unreadable);
        let boards: Vec<_> = p.lines.iter().map(|l| (l.name.as_str(), l.board)).collect();
        assert_eq!(
            boards,
            vec![
                ("Ancient Bronze Dragon", Board::Main),
                ("Wolverine, Claws Out", Board::Main),
                ("April O'Neil, Live on the Scene", Board::Side),
                ("Biogenic Ooze", Board::Side),
                ("Ignis Scientia", Board::Side),
                ("Tempestra, Dame of Games", Board::Side),
                ("Donatello, the Brains", Board::Commander),
                ("Leonardo, the Balance", Board::Commander),
            ]
        );
    }

    #[test]
    fn a_header_starting_a_block_keeps_its_cards_on_its_board() {
        // A last block that starts with a `SIDEBOARD:` header is that board's, not the commander's.
        let p = parse("1 Sol Ring\n\nSIDEBOARD:\n1 Pyroblast\n");
        assert_eq!(p.lines[0].board, Board::Main);
        assert_eq!(p.lines[1].board, Board::Side);
        let p = parse("1 Sol Ring\n\nSIDEBOARD:\n1 Pyroblast\n1 Red Elemental Blast\n");
        assert_eq!(p.lines[1].board, Board::Side);
        assert_eq!(p.lines[2].board, Board::Side);
        // A header in mid-block starts a new block, and the cards before it stay put.
        let p = parse("1 Sol Ring\n\n1 B\nSIDEBOARD:\n1 C");
        assert_eq!(p.lines[0].board, Board::Main);
        assert_eq!(p.lines[1].board, Board::Main);
        assert_eq!(p.lines[2].board, Board::Side);
    }

    #[test]
    fn foil_markers_and_split_names() {
        assert_eq!(
            one("1 Sol Ring (C19) 221 *F*").number.as_deref(),
            Some("221")
        );
        assert_eq!(one("1 Fire // Ice").name, "Fire // Ice");
    }

    #[test]
    fn nothing_is_dropped() {
        let p = parse("0 Sol Ring\n1x \n1 Sol Ring");
        assert_eq!(p.lines.len(), 1);
        assert_eq!(p.unreadable.len(), 2);
    }
}
