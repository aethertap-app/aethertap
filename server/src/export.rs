//! Exports: what a computer's browser needs to write a print as a PDF, and the count of what was
//! exported.

use std::collections::{BTreeSet, HashMap};

use aethertap_print::presets::{AiApply, Sheet};
use axum::Json;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::Value;

pub use aethertap_print::export::{JPEG_QUALITY, square_preview};

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};
use crate::images;
use crate::prints::{Slot, card_values, copies_by_card, counted_printing};
use crate::time::now;

/// The one upscaling model, by its file under `/models/`.
const MODEL_FILE: &str = "realesr-general-x4v3.onnx";

/// Scryfall's PNG is 745 pixels across a 63 mm card: about 300 DPI.
const SCRYFALL_DPI: u32 = 300;

/// Where a slot's art comes from: an image address, how much bleed the image already has, and
/// its resolution at card size.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Source {
    pub url: String,
    /// Thousandths of a millimetre, so it can key a map.
    pub bleed_um: u32,
    pub dpi: u32,
}

impl Source {
    /// The same image through the app's proxy, for the browser.
    pub fn proxied(&self) -> String {
        self.url
            .strip_prefix("https://lh3.googleusercontent.com/d/")
            .and_then(|rest| rest.strip_suffix("=s0"))
            .map(|id| images::mpc_image(id, None))
            .or_else(|| crate::scryfall::proxied(&self.url))
            .unwrap_or_default()
    }
}

/// Where a slot's art comes from: its MPC Autofill art, or, when it has none, the card's
/// Scryfall picture. None when Scryfall has no picture of that face either: only that leaves a
/// card with no art to print.
fn source(slot: &Slot, card: &Value) -> Option<Source> {
    if let Some(art) = &slot.art {
        return Some(Source {
            url: images::mpc_full(&art.id),
            bleed_um: 3175,
            dpi: art.dpi,
        });
    }
    let face = usize::from(slot.face);
    let png = card
        .pointer("/image_uris/png")
        .filter(|_| face == 0)
        .or_else(|| card.pointer(&format!("/card_faces/{face}/image_uris/png")))
        .and_then(Value::as_str)
        .filter(|u| u.starts_with("https://cards.scryfall.io/"));
    png.map(|url| Source {
        url: url.to_owned(),
        bleed_um: 0,
        dpi: SCRYFALL_DPI,
    })
}

/// The name one face of a card goes by: a double faced card's name is "Front // Back", and each
/// face prints and is named by its own part.
fn face_name(card: &Value, face: u8) -> &str {
    let name = card.get("name").and_then(Value::as_str).unwrap_or("a card");
    name.split(" // ").nth(usize::from(face)).unwrap_or(name)
}

/// Whether a print's settings ask for art of this resolution to be upscaled: every card, or art
/// below the resolution the print exports at.
fn upscaled(dpi: u32, sheet: &Sheet) -> bool {
    let ai = &sheet.ai;
    ai.enabled && (ai.apply == AiApply::All || dpi < sheet.dpi)
}

/// The slots checked: the print has cards, and every card has art to print. The answer is every
/// slot's art and its card's face name, in order; an empty slot is none.
async fn checked_sources(
    state: &AppState,
    slots: &[Option<Slot>],
) -> AppResult<Vec<Option<(Source, String)>>> {
    if slots.iter().flatten().next().is_none() {
        return Err(AppError::bad("The print has no cards"));
    }
    slot_sources(state, slots).await
}

/// Refuses a print that cannot be exported: one with no cards, or, by name, cards with no art to
/// print. Asked before a print is exported, queued or sent.
pub(crate) async fn printable(state: &AppState, slots: &[Option<Slot>]) -> AppResult<()> {
    checked_sources(state, slots).await?;
    Ok(())
}

/// A print as it is saved, ready to export: its name, its sheet, its slots and every slot's art
/// and its card's face name. One that waits for the user's answer, has no cards or has a card with
/// no art to print is refused.
async fn exportable(
    state: &AppState,
    user_id: i64,
    id: i64,
) -> AppResult<(
    String,
    Sheet,
    Vec<Option<Slot>>,
    Vec<Option<(Source, String)>>,
)> {
    let row = sqlx::query!(
        "SELECT name, sheet, slots FROM prints WHERE id = ? AND user_id = ?",
        id,
        user_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let sheet = serde_json::from_str(&row.sheet).map_err(|e| AppError::Internal(e.to_string()))?;
    let slots: Vec<Option<Slot>> =
        serde_json::from_str(&row.slots).map_err(|e| AppError::Internal(e.to_string()))?;
    crate::received::answered(state, user_id, id).await?;
    let sources = checked_sources(state, &slots).await?;
    Ok((row.name, sheet, slots, sources))
}

/// A print's name as a file's: the letters and digits of every language, and "print" when nothing
/// is left of them.
fn file_stem(name: &str) -> String {
    let stem: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_owned();
    if stem.is_empty() {
        "print".to_owned()
    } else {
        stem
    }
}

/// One picture of a print, as the browser prepares it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Piece {
    /// The card it is on first, for errors.
    name: String,
    /// The full size art, through the image proxy.
    source: String,
    /// The bleed the art already has, in thousandths of a millimetre.
    bleed_um: u32,
    /// Whether the print asks for it to be made larger with the model.
    upscale: bool,
}

/// Everything the browser needs to prepare a print's PDF.
#[derive(Serialize, utoipa::ToSchema)]
pub struct Plan {
    sheet: Sheet,
    /// Each slot's place in `pieces`; none for an empty slot.
    slots: Vec<Option<usize>>,
    pieces: Vec<Piece>,
    /// The model file under `/models/`.
    model: &'static str,
    /// What the PDF is named, without its ending.
    file: String,
}

/// What the browser needs to prepare the PDF of a print as it is now.
#[utoipa::path(get, path = "/api/prints/{id}/export-plan", params(("id" = i64, Path)), responses((status = OK, body = Plan)))]
pub async fn plan(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    UrlPath(id): UrlPath<i64>,
) -> AppResult<Json<Plan>> {
    let (name, sheet, _slots, sources) = exportable(&state, session.user_id, id).await?;
    let distinct = distinct_with_names(&sources);
    Ok(Json(Plan {
        slots: picture_numbers(&sources, &distinct),
        pieces: distinct
            .iter()
            .map(|(source, name)| Piece {
                name: name.clone(),
                source: source.proxied(),
                bleed_um: source.bleed_um,
                upscale: upscaled(source.dpi, &sheet),
            })
            .collect(),
        sheet,
        model: MODEL_FILE,
        file: file_stem(&name),
    }))
}

/// Counts a print's copies as exported: the browser has saved its PDF.
#[utoipa::path(post, path = "/api/prints/{id}/exported", params(("id" = i64, Path)), responses((status = NO_CONTENT)))]
pub async fn exported(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    UrlPath(id): UrlPath<i64>,
) -> AppResult<StatusCode> {
    let (_, _, slots, _) = exportable(&state, session.user_id, id).await?;
    let by_card = copies_by_card(&state, counted_printing(&slots)).await?;
    let mut tx = crate::db::begin(&state.db).await?;
    count(&mut tx, id, by_card, now()).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Adds the copies a print's PDF holds to its owner's exported totals.
async fn count(
    tx: &mut sqlx::SqliteConnection,
    print_id: i64,
    by_card: std::collections::BTreeMap<String, i64>,
    at: i64,
) -> AppResult<()> {
    let user_id = sqlx::query_scalar!(
        "UPDATE prints SET exported_at = ? WHERE id = ? RETURNING user_id",
        at,
        print_id
    )
    .fetch_one(&mut *tx)
    .await?;
    for (card, copies) in by_card {
        sqlx::query!(
            "INSERT INTO exported_cards (user_id, card, copies) VALUES (?, ?, ?)
             ON CONFLICT (user_id, card) DO UPDATE SET copies = copies + excluded.copies",
            user_id,
            card,
            copies
        )
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// The names of the cards a print has no art to print, by the very rule the export refuses on:
/// the faces Scryfall has no picture of and that hold no MPC art. Counted once each, in the order
/// the refusal would list them. `cards` holds every printing's data by Scryfall id; a slot whose
/// printing is not kept is left for the export to refuse.
pub fn without_art<S: std::hash::BuildHasher>(
    slots: &[Option<Slot>],
    cards: &HashMap<String, Value, S>,
) -> Vec<String> {
    let mut missing: Vec<String> = Vec::new();
    for slot in slots.iter().flatten() {
        let Some(card) = cards.get(&slot.card) else {
            continue;
        };
        if source(slot, card).is_none() {
            let name = face_name(card, slot.face).to_owned();
            if !missing.contains(&name) {
                missing.push(name);
            }
        }
    }
    missing
}

/// Each slot's art and its card's face name, in order; an empty slot is none. A slot with no MPC
/// art prints its card's Scryfall picture. The cards Scryfall has no picture of are refused
/// together, by name: only those have no art to print. Every printing's data is asked for at
/// once, however many cards the print holds.
async fn slot_sources(
    state: &AppState,
    slots: &[Option<Slot>],
) -> AppResult<Vec<Option<(Source, String)>>> {
    let wanted: BTreeSet<String> = slots.iter().flatten().map(|s| s.card.clone()).collect();
    let cards = card_values(state, &wanted).await?;
    let missing = without_art(slots, &cards);
    if !missing.is_empty() {
        return Err(AppError::bad(format!(
            "No art to print for: {}",
            // A card's own name may hold commas, so the names are told apart by "; ".
            missing.join("; ")
        )));
    }
    let mut out = Vec::with_capacity(slots.len());
    for slot in slots {
        let Some(slot) = slot else {
            out.push(None);
            continue;
        };
        let Some(card) = cards.get(&slot.card) else {
            return Err(AppError::Internal(format!("card {} not kept", slot.card)));
        };
        let source = source(slot, card).ok_or_else(|| {
            AppError::Internal(format!("card {} passed the check without art", slot.card))
        })?;
        out.push(Some((source, face_name(card, slot.face).to_owned())));
    }
    Ok(out)
}

/// The distinct art sources in the order of their first slot, each with the name of the card on
/// it.
fn distinct_with_names(slot_sources: &[Option<(Source, String)>]) -> Vec<(Source, String)> {
    let mut distinct: Vec<(Source, String)> = Vec::new();
    for (source, name) in slot_sources.iter().flatten() {
        if !distinct.iter().any(|(s, _)| s == source) {
            distinct.push((source.clone(), name.clone()));
        }
    }
    distinct
}

/// Each slot's picture number: the place of its source among the distinct ones.
fn picture_numbers(
    slot_sources: &[Option<(Source, String)>],
    distinct: &[(Source, String)],
) -> Vec<Option<usize>> {
    let number_of: HashMap<&Source, usize> = distinct
        .iter()
        .enumerate()
        .map(|(n, (source, _))| (source, n))
        .collect();
    slot_sources
        .iter()
        .map(|entry| entry.as_ref().map(|(source, _)| number_of[source]))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::prints::MpcArt;
    use serde_json::json;

    #[test]
    fn low_res_only_skips_art_at_the_export_resolution() {
        let mut sheet = Sheet {
            dpi: 1200,
            ..Sheet::default()
        };
        sheet.ai.enabled = true;
        // At 1200 DPI: an 800 DPI scan is upscaled, a 1200 DPI one is not.
        assert!(upscaled(800, &sheet));
        assert!(!upscaled(1200, &sheet));
        sheet.dpi = 600;
        assert!(!upscaled(800, &sheet));
        sheet.ai.apply = AiApply::All;
        assert!(upscaled(1200, &sheet));
        sheet.ai.enabled = false;
        assert!(!upscaled(300, &sheet));
    }

    #[test]
    fn the_file_name_keeps_the_letters_of_every_language() {
        assert_eq!(file_stem("Sol Ring 01"), "Sol-Ring-01");
        // Letters of every language stay; a mark between words becomes the dash.
        assert_eq!(file_stem("Über Deck"), "Über-Deck");
        assert_eq!(file_stem("Прокси"), "Прокси");
        // Nothing left of the name: the file is named "print", never ".pdf".
        assert_eq!(file_stem("!!!"), "print");
        assert_eq!(file_stem(""), "print");
    }

    fn card(name: &str) -> Value {
        json!({ "name": name, "image_uris": { "png": "https://cards.scryfall.io/front.png" } })
    }

    fn slot(art: Option<MpcArt>) -> Slot {
        Slot {
            card: "c".into(),
            face: 0,
            art,
            by_hand: false,
            not_found: false,
        }
    }

    #[test]
    fn a_slot_prints_its_mpc_art_or_its_scryfall_picture() {
        let card = card("Sol Ring");
        // MPC art prints from MPC.
        let mpc = slot(Some(MpcArt {
            id: "a".into(),
            name: "A".into(),
            dpi: 800,
            source: "MPC".into(),
        }));
        assert_eq!(source(&mpc, &card).unwrap().url, images::mpc_full("a"));
        // No art: the card's Scryfall picture prints in its place.
        let scryfall = source(&slot(None), &card).unwrap();
        assert_eq!(scryfall.url, "https://cards.scryfall.io/front.png");
        assert_eq!(scryfall.dpi, SCRYFALL_DPI);
        // A card Scryfall holds no picture of, and no MPC art: no art to print.
        let bare = json!({ "name": "Sol Ring" });
        assert!(source(&slot(None), &bare).is_none());
    }

    #[test]
    fn a_back_face_prints_its_own_picture_and_name() {
        let dfc = json!({
            "name": "Delver of Secrets // Insectile Aberration",
            "card_faces": [
                { "image_uris": { "png": "https://cards.scryfall.io/front.png" } },
                { "image_uris": { "png": "https://cards.scryfall.io/back.png" } }
            ]
        });
        let mut back = slot(None);
        back.face = 1;
        assert_eq!(
            source(&back, &dfc).unwrap().url,
            "https://cards.scryfall.io/back.png"
        );
        assert_eq!(face_name(&dfc, 0), "Delver of Secrets");
        assert_eq!(face_name(&dfc, 1), "Insectile Aberration");
        // A card with one face is named whole.
        let one = card("Sol Ring");
        assert_eq!(face_name(&one, 0), "Sol Ring");
    }

    #[test]
    fn the_distinct_pieces_keep_the_order_and_card_of_their_first_slot() {
        let source = |url: &str| Source {
            url: url.into(),
            bleed_um: 0,
            dpi: 800,
        };
        let (a, b) = (source("a"), source("b"));
        let slots: Vec<Option<(Source, String)>> = vec![
            Some((b.clone(), "one".into())),
            None,
            Some((a.clone(), "two".into())),
            Some((b.clone(), "three".into())),
            Some((a.clone(), "four".into())),
        ];
        let distinct = distinct_with_names(&slots);
        assert_eq!(distinct, vec![(b, "one".into()), (a, "two".into())]);
        assert_eq!(
            picture_numbers(&slots, &distinct),
            [Some(0), None, Some(1), Some(0), Some(1)]
        );
    }
}
