//! A sheet's whole layout, its defaults and the checks they pass, as every print is made from it.

use serde::{Deserialize, Serialize};

use crate::error::Error;

/// Export resolutions offered, in dots per inch of the card.
pub const DPI_CHOICES: [u32; 6] = [300, 600, 900, 1200, 1800, 2400];

/// Registration marks for the cutter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum Marks {
    None,
    /// A filled square top left and L marks at the top right and bottom left.
    Silhouette,
}

/// Opt-in help for the cutting, all off by default.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields, default)]
pub struct Cutting {
    /// A cut path in the PDF, on its own layer in a spot colour the cutter follows.
    pub cut_layer: bool,
    /// The same cut path as a PDF of its own.
    pub cut_file: bool,
    /// The art's bleed grows to fill the gaps between cards.
    pub fill_gaps: bool,
    /// The spot colour's name, as the cutter's software expects it.
    pub cut_spot: String,
    pub marks: Marks,
    /// Distance of the marks from the sheet's edges.
    pub marks_inset_mm: f64,
}

impl Default for Cutting {
    fn default() -> Self {
        Self {
            cut_layer: false,
            cut_file: false,
            fill_gaps: false,
            cut_spot: "CutContour".to_owned(),
            marks: Marks::None,
            marks_inset_mm: 15.5,
        }
    }
}

/// How MPC Autofill art is searched for and picked. A slot with no chosen art prints its card's
/// Scryfall picture. Unknown fields are ignored: sheets saved before carried a source choice.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(default)]
pub struct ArtPick {
    /// MPC Autofill contributors to prefer; empty for any.
    pub contributors: Vec<String>,
    /// MPC Autofill tags to prefer; empty for any.
    pub tags: Vec<String>,
    /// Words to prefer in the scan's name, where artists are often written; empty for any.
    pub text: String,
    pub language: String,
    /// The resolution floor a picked scan must reach; none takes the print's own DPI.
    pub min_dpi: Option<u32>,
}

impl Default for ArtPick {
    fn default() -> Self {
        Self {
            contributors: Vec::new(),
            tags: Vec::new(),
            text: String::new(),
            language: "EN".to_owned(),
            min_dpi: None,
        }
    }
}

/// Which cards are upscaled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum AiApply {
    All,
    /// Only art below the resolution the print exports at.
    LowRes,
}

/// Upscaling, run in the owner's browser before an export, always with Real-ESRGAN General
/// x4v3. Unknown fields are ignored: sheets saved before carried a choice of model.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(default)]
pub struct AiUpscale {
    pub enabled: bool,
    /// The model run twice, 16 times larger, for more detail; about twice as slow.
    pub double_pass: bool,
    pub apply: AiApply,
}

impl Default for AiUpscale {
    fn default() -> Self {
        Self {
            enabled: false,
            double_pass: false,
            apply: AiApply::LowRes,
        }
    }
}

/// What a card's guide draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum GuideShape {
    Corners,
    Outline,
    /// Cut ticks: each trim line carried out into the bleed, stopping short of the
    /// corner, as far as the next card's bleed or past the grid into the margin.
    Ticks,
}

/// Where card guides sit against the cut line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum GuidePlace {
    Inside,
    Centre,
    Outside,
}

/// A sheet's whole layout. A field missing from a stored sheet takes the default value, so
/// sheets saved before a field existed still load.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(deny_unknown_fields, default)]
pub struct Sheet {
    pub page_width_mm: f64,
    pub page_height_mm: f64,
    pub columns: u32,
    pub rows: u32,
    pub bleed_mm: f64,
    pub gap_x_mm: f64,
    pub gap_y_mm: f64,
    pub dpi: u32,
    /// The DPI follows the art picked: the app works it out and writes `dpi`.
    pub dpi_auto: bool,
    /// Moves the whole grid; + is right and down.
    pub offset_x_mm: f64,
    pub offset_y_mm: f64,
    /// Turns the sheet's content around its centre; + is clockwise.
    pub rotation_deg: f64,
    /// Lines along every trim edge across the whole sheet, under the cards.
    pub page_lines: bool,
    pub page_numbers: bool,
    pub guides: bool,
    pub guide_color: String,
    pub guide_width_mm: f64,
    pub guide_shape: GuideShape,
    pub guide_length_mm: f64,
    pub guide_place: GuidePlace,
    pub cutting: Cutting,
    pub ai: AiUpscale,
    pub art: ArtPick,
}

impl Default for Sheet {
    /// The default layout: 4 by 5 cards with a 2 mm bleed touching each other, centred, grey
    /// cut ticks and nothing else. Everything is in millimetres, so a higher DPI keeps the
    /// same sheet.
    fn default() -> Self {
        Self {
            page_width_mm: 320.0,
            page_height_mm: 470.0,
            columns: 4,
            rows: 5,
            bleed_mm: 2.0,
            gap_x_mm: 0.0,
            gap_y_mm: 0.0,
            dpi: 600,
            dpi_auto: true,
            offset_x_mm: 0.0,
            offset_y_mm: 0.0,
            rotation_deg: 0.0,
            page_lines: false,
            page_numbers: false,
            guides: true,
            guide_color: "#a1a1a1".to_owned(),
            guide_width_mm: 0.15,
            guide_shape: GuideShape::Ticks,
            guide_length_mm: 3.0,
            guide_place: GuidePlace::Centre,
            cutting: Cutting::default(),
            ai: AiUpscale::default(),
            art: ArtPick::default(),
        }
    }
}

impl Sheet {
    /// The sheet's page setup: the same sheet with the art, the upscaling and the DPI at the
    /// built-in's values. A preset holds only the page setup; the rest belongs to the print.
    #[must_use]
    pub fn page_setup(self) -> Self {
        let defaults = Sheet::default();
        Self {
            art: defaults.art,
            ai: defaults.ai,
            dpi: defaults.dpi,
            dpi_auto: defaults.dpi_auto,
            ..self
        }
    }

    pub fn check(&self) -> Result<(), Error> {
        let within = |v: f64, lo: f64, hi: f64| v.is_finite() && (lo..=hi).contains(&v);
        if !within(self.page_width_mm, 50.0, 2000.0) || !within(self.page_height_mm, 50.0, 2000.0) {
            return Err(Error::Bad("Sheet size must be 50 to 2000 mm".into()));
        }
        if !(1..=10).contains(&self.columns) || !(1..=10).contains(&self.rows) {
            return Err(Error::Bad("Columns and rows must be 1 to 10".into()));
        }
        if !within(self.bleed_mm, 0.0, 10.0) {
            return Err(Error::Bad("Bleed must be 0 to 10 mm".into()));
        }
        if !within(self.gap_x_mm, 0.0, 50.0) || !within(self.gap_y_mm, 0.0, 50.0) {
            return Err(Error::Bad("Gaps must be 0 to 50 mm".into()));
        }
        if !DPI_CHOICES.contains(&self.dpi) {
            return Err(Error::Bad("Unsupported DPI".into()));
        }
        if !within(self.offset_x_mm, -100.0, 100.0) || !within(self.offset_y_mm, -100.0, 100.0) {
            return Err(Error::Bad("Offset must be -100 to 100 mm".into()));
        }
        if !within(self.rotation_deg, -90.0, 90.0) {
            return Err(Error::Bad("Rotation must be -90 to 90 degrees".into()));
        }
        let hex = self.guide_color.strip_prefix('#').unwrap_or_default();
        if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(Error::Bad("Guide colour must be like #39ff14".into()));
        }
        if !within(self.guide_width_mm, 0.05, 2.0) || !within(self.guide_length_mm, 0.5, 20.0) {
            return Err(Error::Bad(
                "Guide width must be 0.05 to 2 mm, length 0.5 to 20 mm".into(),
            ));
        }
        let spot = &self.cutting.cut_spot;
        if spot.is_empty()
            || spot.len() > 40
            || !spot
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(Error::Bad(
                "Spot colour name must be 1 to 40 letters, digits, - or _".into(),
            ));
        }
        if !within(self.cutting.marks_inset_mm, 0.0, 50.0) {
            return Err(Error::Bad("Marks inset must be 0 to 50 mm".into()));
        }
        let a = &self.art;
        if [&a.text, &a.language]
            .iter()
            .any(|s| s.chars().count() > 100)
        {
            return Err(Error::Bad(
                "Art preferences must be at most 100 characters".into(),
            ));
        }
        for list in [&a.contributors, &a.tags] {
            if list.len() > 20 || list.iter().any(|s| s.is_empty() || s.chars().count() > 100) {
                return Err(Error::Bad(
                    "At most 20 art preferences, each 1 to 100 characters".into(),
                ));
            }
        }
        if a.min_dpi.is_some_and(|d| !DPI_CHOICES.contains(&d)) {
            return Err(Error::Bad("Unsupported minimum DPI".into()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Sheet;

    #[test]
    fn the_default_sheet_is_valid_and_fits() {
        let s = Sheet::default();
        assert!(s.check().is_ok());
        let cell_w = 63.0 + 2.0 * s.bleed_mm;
        let cell_h = 88.0 + 2.0 * s.bleed_mm;
        let grid_w = f64::from(s.columns) * cell_w + f64::from(s.columns - 1) * s.gap_x_mm;
        let grid_h = f64::from(s.rows) * cell_h + f64::from(s.rows - 1) * s.gap_y_mm;
        assert!((grid_w - 268.0).abs() < 1e-9 && grid_w <= s.page_width_mm);
        assert!((grid_h - 460.0).abs() < 1e-9 && grid_h <= s.page_height_mm);
    }

    #[test]
    fn a_sheet_saved_before_new_fields_still_loads() {
        let old = r#"{"page_width_mm":300.0,"page_height_mm":400.0,"columns":3,"rows":3,"bleed_mm":2.0,"gap_x_mm":0.0,"gap_y_mm":0.0,"dpi":900}"#;
        let s: Sheet = serde_json::from_str(old).unwrap();
        assert_eq!(
            (s.columns, s.page_lines, s.guide_color.as_str()),
            (3, false, "#a1a1a1")
        );
        assert!(s.check().is_ok());
        // A sheet from before dpi_auto took the default's true with it.
        assert!(s.dpi_auto);
    }

    #[test]
    fn an_art_pick_saved_before_the_lists_still_loads() {
        // The source choice an old sheet carried is ignored; a preset no longer keeps it at all.
        let old = r#"{"art":{"source":"mpc","contributor":"JohnPrime","tag":"Retro","text":"Rebecca","language":"EN"}}"#;
        let s: Sheet = serde_json::from_str(old).unwrap();
        assert_eq!(s.art.contributors, Vec::<String>::new());
        assert_eq!(s.art.tags, Vec::<String>::new());
        assert_eq!(s.art.min_dpi, None);
        assert!(s.check().is_ok());
    }

    #[test]
    fn page_setup_keeps_the_page_and_takes_the_default_for_the_rest() {
        let mut s = Sheet {
            page_width_mm: 300.0,
            dpi: 2400,
            dpi_auto: false,
            ..Sheet::default()
        };
        s.art.tags = vec!["Retro".to_owned()];
        s.ai.enabled = true;
        let p = s.page_setup();
        assert_eq!(p.page_width_mm, 300.0);
        assert_eq!((p.dpi, p.dpi_auto), (600, true));
        assert!(!p.ai.enabled);
        assert_eq!(p.art.tags, Vec::<String>::new());
    }

    #[test]
    fn the_art_preferences_are_checked() {
        let mut s = Sheet::default();
        // Lists of at most 20, each one name of 1 to 100 characters.
        s.art.contributors = (0..21).map(|i| format!("c{i}")).collect();
        assert!(s.check().is_err());
        s.art.contributors = vec!["c".repeat(101)];
        assert!(s.check().is_err());
        s.art.contributors = vec![String::new()];
        assert!(s.check().is_err());
        s.art.contributors = Vec::new();
        s.art.tags = vec!["Retro".to_owned()];
        // The floor is one of the offered resolutions, when there is one.
        s.art.min_dpi = Some(500);
        assert!(s.check().is_err());
        s.art.min_dpi = Some(1200);
        assert!(s.check().is_ok());
    }
}
