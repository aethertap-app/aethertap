//! A print written as a PDF: the geometry of its sheet, measured against the sheets it draws:
//! the default sheet and the page line sheet, and the writing of the print and its cut file.

use std::collections::HashMap;
use std::io::Write;

use num_traits::ToPrimitive;

use crate::error::Error;
use crate::pdf::{PdfWriter, hex_text, num};
use crate::presets::{GuidePlace, GuideShape, Marks, Sheet};

pub const CARD_W: f64 = 63.0;
pub const CARD_H: f64 = 88.0;
/// The bleed MPC Autofill scans carry: an eighth of an inch.
pub const MPC_BLEED: f64 = 3.175;
const CORNER_MM: f64 = 2.5;
/// How far cut ticks stop short of a card's corner, as the default sheet draws them.
const TICK_GAP_MM: f64 = 0.5;
/// The JPEG quality of every card, as the default sheet has them, at whatever DPI.
pub const JPEG_QUALITY: u8 = 85;
/// How a card's pixel size is rounded, named in the prepared card's cache key.
pub const PIXELS: &str = "nearest";
/// Page lines as the page line sheet draws them.
const PAGE_LINE_PT: f64 = 0.78;
const CUT_LINE_PT: f64 = 0.25;
/// Registration marks, as the Silhouette kind draws them: a square and two L marks.
const MARK_SQUARE_MM: f64 = 6.0;
const MARK_LENGTH_MM: f64 = 9.4;
const MARK_THICK_MM: f64 = 1.0;
/// The page number's baseline above the sheet's bottom edge, and its size in points.
const NUMBER_BASELINE_MM: f64 = 2.5;
const NUMBER_SIZE: f64 = 12.0;

pub fn pt(mm: f64) -> f64 {
    mm * 72.0 / 25.4
}

/// Pixels across a length at a resolution, to the nearest pixel: 92 mm at 600 DPI is 2173.
pub(crate) fn px_round(mm: f64, dpi: u32) -> Result<u32, Error> {
    (mm / 25.4 * f64::from(dpi))
        .round()
        .to_u32()
        .ok_or_else(|| Error::Internal(format!("{mm} mm at {dpi} DPI")))
}

/// Where everything sits on a sheet, in millimetres from its top left.
pub struct Geometry {
    /// Each slot's cell, the card and its bleed, row by row.
    pub cells: Vec<(f64, f64)>,
    pub lines_x: Vec<f64>,
    pub lines_y: Vec<f64>,
    /// How far the art reaches past the trim: the bleed, or more when it fills the gaps.
    pub art_bleed: f64,
}

pub fn geometry(s: &Sheet) -> Geometry {
    let b = s.bleed_mm;
    let (cell_w, cell_h) = (CARD_W + 2.0 * b, CARD_H + 2.0 * b);
    let (cols, rows) = (f64::from(s.columns), f64::from(s.rows));
    let grid_w = cols * cell_w + (cols - 1.0) * s.gap_x_mm;
    let grid_h = rows * cell_h + (rows - 1.0) * s.gap_y_mm;
    let x0 = (s.page_width_mm - grid_w) / 2.0 + s.offset_x_mm;
    let y0 = (s.page_height_mm - grid_h) / 2.0 + s.offset_y_mm;
    let mut cells = Vec::new();
    for r in 0..s.rows {
        for c in 0..s.columns {
            cells.push((
                x0 + f64::from(c) * (cell_w + s.gap_x_mm),
                y0 + f64::from(r) * (cell_h + s.gap_y_mm),
            ));
        }
    }
    let edges = |start: f64, n: u32, cell: f64, gap: f64, size: f64| {
        let mut e: Vec<f64> = (0..n)
            .flat_map(|i| {
                let at = start + f64::from(i) * (cell + gap) + b;
                [at, at + size]
            })
            .collect();
        e.sort_by(f64::total_cmp);
        e.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
        e
    };
    let fill = if s.cutting.fill_gaps {
        s.gap_x_mm.min(s.gap_y_mm) / 2.0
    } else {
        0.0
    };
    Geometry {
        lines_x: edges(x0, s.columns, cell_w, s.gap_x_mm, CARD_W),
        lines_y: edges(y0, s.rows, cell_h, s.gap_y_mm, CARD_H),
        cells,
        art_bleed: b + fill,
    }
}

/// Helvetica's widths for the characters a page number uses, in thousandths of the size.
fn helvetica_width(text: &str) -> f64 {
    text.chars()
        .map(|c| match c {
            'P' => 667.0,
            ' ' | '/' => 278.0,
            _ => 556.0,
        })
        .sum::<f64>()
        * NUMBER_SIZE
        / 1000.0
}

/// A point in millimetres from the top left, as PDF writes it: points from the bottom left.
fn point(x_mm: f64, y_mm: f64, page_h_mm: f64) -> String {
    format!("{} {}", num(pt(x_mm)), num(pt(page_h_mm - y_mm)))
}

/// A card's trim with rounded corners, as path operators.
fn rounded_trim(left: f64, top: f64, page_h: f64) -> String {
    let (right, bottom, radius) = (left + CARD_W, top + CARD_H, CORNER_MM);
    // The control point distance that makes a Bezier curve a quarter circle.
    let ctrl = radius * 0.552_284_75;
    let at = |x: f64, y: f64| point(x, y, page_h);
    let curve = |a: (f64, f64), b: (f64, f64), end: (f64, f64)| {
        format!("{} {} {} c", at(a.0, a.1), at(b.0, b.1), at(end.0, end.1))
    };
    [
        format!("{} m", at(left + radius, top)),
        format!("{} l", at(right - radius, top)),
        curve(
            (right - radius + ctrl, top),
            (right, top + radius - ctrl),
            (right, top + radius),
        ),
        format!("{} l", at(right, bottom - radius)),
        curve(
            (right, bottom - radius + ctrl),
            (right - radius + ctrl, bottom),
            (right - radius, bottom),
        ),
        format!("{} l", at(left + radius, bottom)),
        curve(
            (left + radius - ctrl, bottom),
            (left, bottom - radius + ctrl),
            (left, bottom - radius),
        ),
        format!("{} l", at(left, top + radius)),
        curve(
            (left, top + radius - ctrl),
            (left + radius - ctrl, top),
            (left + radius, top),
        ),
        "h".to_owned(),
    ]
    .join(" ")
}

/// How far a cut tick may reach out of each side of a card's trim, left, top, right and bottom:
/// to the middle of the space before the next card, or without end past the grid's edge.
fn tick_reach(sheet: &Sheet, at: usize) -> [f64; 4] {
    let columns = usize::try_from(sheet.columns).unwrap_or(1).max(1);
    let rows = usize::try_from(sheet.rows).unwrap_or(1).max(1);
    let (col, row) = (at % columns, at / columns);
    let side = |inner: bool, gap: f64| {
        if inner {
            sheet.bleed_mm + gap / 2.0
        } else {
            f64::INFINITY
        }
    };
    [
        side(col > 0, sheet.gap_x_mm),
        side(row > 0, sheet.gap_y_mm),
        side(col + 1 < columns, sheet.gap_x_mm),
        side(row + 1 < rows, sheet.gap_y_mm),
    ]
}

/// The cut ticks around one trim: each edge carried on past the corner, from
/// `TICK_GAP_MM` out to the guide's length or to `reach`, whichever is nearer.
fn tick_lines(trim: (f64, f64), sheet: &Sheet, reach: [f64; 4]) -> Vec<Vec<(f64, f64)>> {
    let gap = TICK_GAP_MM;
    let (left, top) = trim;
    let (right, bottom) = (left + CARD_W, top + CARD_H);
    let [to_left, to_top, to_right, to_bottom] =
        reach.map(|reach| (gap + sheet.guide_length_mm).min(reach));
    [
        (to_left, (left - gap, top), (left - to_left, top)),
        (to_left, (left - gap, bottom), (left - to_left, bottom)),
        (to_right, (right + gap, top), (right + to_right, top)),
        (to_right, (right + gap, bottom), (right + to_right, bottom)),
        (to_top, (left, top - gap), (left, top - to_top)),
        (to_top, (right, top - gap), (right, top - to_top)),
        (to_bottom, (left, bottom + gap), (left, bottom + to_bottom)),
        (
            to_bottom,
            (right, bottom + gap),
            (right, bottom + to_bottom),
        ),
    ]
    .into_iter()
    .filter(|(end, _, _)| *end > gap)
    .map(|(_, from, to)| vec![from, to])
    .collect()
}

/// The guide's strokes around one trim, in millimetres from the top left.
fn guide_lines(trim: (f64, f64), sheet: &Sheet, reach: [f64; 4]) -> Vec<Vec<(f64, f64)>> {
    if sheet.guide_shape == GuideShape::Ticks {
        return tick_lines(trim, sheet, reach);
    }
    let shift = match sheet.guide_place {
        GuidePlace::Outside => sheet.guide_width_mm / 2.0,
        GuidePlace::Inside => -sheet.guide_width_mm / 2.0,
        GuidePlace::Centre => 0.0,
    };
    let (left, top) = (trim.0 - shift, trim.1 - shift);
    let (right, bottom) = (left + CARD_W + 2.0 * shift, top + CARD_H + 2.0 * shift);
    match sheet.guide_shape {
        GuideShape::Outline => vec![vec![
            (left, top),
            (right, top),
            (right, bottom),
            (left, bottom),
            (left, top),
        ]],
        GuideShape::Ticks => Vec::new(),
        GuideShape::Corners => {
            let len = sheet.guide_length_mm;
            vec![
                vec![(left, top + len), (left, top), (left + len, top)],
                vec![(right - len, top), (right, top), (right, top + len)],
                vec![
                    (right, bottom - len),
                    (right, bottom),
                    (right - len, bottom),
                ],
                vec![(left + len, bottom), (left, bottom), (left, bottom - len)],
            ]
        }
    }
}

fn hex_colour(hex: &str) -> String {
    let channel = |at: usize| {
        u8::from_str_radix(hex.get(at..at + 2).unwrap_or("00"), 16)
            .map_or_else(|_| "0".into(), |v| num(f64::from(v) / 255.0))
    };
    format!("{} {} {}", channel(1), channel(3), channel(5))
}

/// Silhouette's marks: a filled square top left, L marks top right and bottom left.
fn marks(sheet: &Sheet) -> String {
    let (page_w, page_h) = (sheet.page_width_mm, sheet.page_height_mm);
    let inset = sheet.cutting.marks_inset_mm;
    let rect = |x: f64, y: f64, width: f64, height: f64| {
        format!(
            "{} {} {} re",
            point(x, y + height, page_h),
            num(pt(width)),
            num(pt(height))
        )
    };
    let (len, thick) = (MARK_LENGTH_MM, MARK_THICK_MM);
    format!(
        "q 0 0 0 rg {} {} {} {} {} f Q",
        rect(inset, inset, MARK_SQUARE_MM, MARK_SQUARE_MM),
        rect(page_w - inset - len, inset, len, thick),
        rect(page_w - inset - thick, inset, thick, len),
        rect(inset, page_h - inset - thick, len, thick),
        rect(inset, page_h - inset - len, thick, len)
    )
}

/// Lines along every trim edge, across the whole sheet.
fn page_lines(sheet: &Sheet, geo: &Geometry) -> Vec<String> {
    let (page_w, page_h) = (pt(sheet.page_width_mm), pt(sheet.page_height_mm));
    let across = geo.lines_x.iter().map(|x| {
        let x = num(pt(*x));
        format!(
            "q 0 0 0 RG {PAGE_LINE_PT} w [] 0 d {x} 0 m {x} {} l S Q",
            num(page_h)
        )
    });
    let down = geo.lines_y.iter().map(|y| {
        let y = num(page_h - pt(*y));
        format!(
            "q 0 0 0 RG {PAGE_LINE_PT} w [] 0 d 0 {y} m {} {y} l S Q",
            num(page_w)
        )
    });
    across.chain(down).collect()
}

/// Every card's guides, as one stroked path.
fn guides(sheet: &Sheet, geo: &Geometry, images: &[Option<String>]) -> String {
    let path: Vec<String> = geo
        .cells
        .iter()
        .zip(images)
        .enumerate()
        .filter(|(_, (_, image))| image.is_some())
        .flat_map(|(at, ((x, y), _))| {
            guide_lines(
                (x + sheet.bleed_mm, y + sheet.bleed_mm),
                sheet,
                tick_reach(sheet, at),
            )
        })
        .flat_map(|line| {
            line.iter()
                .enumerate()
                .map(|(n, (x, y))| {
                    let op = if n == 0 { "m" } else { "l" };
                    format!("{} {op}", point(*x, *y, sheet.page_height_mm))
                })
                .collect::<Vec<_>>()
        })
        .collect();
    format!(
        "q {} RG {} w [] 0 d {} S Q",
        hex_colour(&sheet.guide_color),
        num(pt(sheet.guide_width_mm)),
        path.join(" ")
    )
}

/// Everything drawn on one sheet: marks, then page lines and images, then guides, the cut path
/// and the page number on top. `images` names each cell's image.
pub fn page_content(
    sheet: &Sheet,
    geo: &Geometry,
    images: &[Option<String>],
    page: usize,
    pages: usize,
) -> String {
    let page_h = sheet.page_height_mm;
    let mut out = Vec::new();
    // Marks find the sheet, so they never turn with its content.
    if sheet.cutting.marks == Marks::Silhouette {
        out.push(marks(sheet));
    }
    let turned = sheet.rotation_deg != 0.0;
    if turned {
        // Clockwise on the page, which in PDF's upward y is a negative angle, about the centre.
        let (sin, cos) = (-sheet.rotation_deg).to_radians().sin_cos();
        let (cx, cy) = (pt(sheet.page_width_mm / 2.0), pt(page_h / 2.0));
        out.push(format!(
            "q {} {} {} {} {} {} cm",
            num(cos),
            num(sin),
            num(-sin),
            num(cos),
            num(cx - cx * cos + cy * sin),
            num(cy - cx * sin - cy * cos)
        ));
    }
    if sheet.page_lines {
        out.extend(page_lines(sheet, geo));
    }
    let art = geo.art_bleed;
    for ((x, y), image) in geo.cells.iter().zip(images) {
        if let Some(name) = image {
            let left = x + sheet.bleed_mm - art;
            let bottom = y + sheet.bleed_mm - art + CARD_H + 2.0 * art;
            out.push(format!(
                "q {} 0 0 {} {} cm /{name} Do Q",
                num(pt(CARD_W + 2.0 * art)),
                num(pt(CARD_H + 2.0 * art)),
                point(left, bottom, page_h)
            ));
        }
    }
    if sheet.guides {
        out.push(guides(sheet, geo, images));
    }
    if sheet.cutting.cut_layer {
        out.push(format!(
            "/OC /OCcut BDC q /Cut CS 1 SCN {CUT_LINE_PT} w {} S Q EMC",
            cut_paths(sheet, geo, images)
        ));
    }
    if turned {
        out.push("Q".into());
    }
    if sheet.page_numbers {
        let text = format!("P {}/{}", page + 1, pages);
        let x = pt(sheet.page_width_mm) / 2.0 - helvetica_width(&text) / 2.0;
        out.push(format!(
            "q BT 0 0 0 rg /F1 {NUMBER_SIZE} Tf 1 0 0 1 {} {} Tm {} Tj ET Q",
            num(x),
            num(pt(NUMBER_BASELINE_MM)),
            hex_text(&text)
        ));
    }
    out.join("\n")
}

/// The cut path: each card's trim with rounded corners.
fn cut_paths(sheet: &Sheet, geo: &Geometry, images: &[Option<String>]) -> String {
    geo.cells
        .iter()
        .zip(images)
        .filter(|(_, image)| image.is_some())
        .map(|((x, y), _)| {
            rounded_trim(x + sheet.bleed_mm, y + sheet.bleed_mm, sheet.page_height_mm)
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The art fitted to its place on the sheet: resized with Lanczos so the card's trim is exactly
/// the trim, its bleed made by repeating the art's outer pixels, or taken from a scan that has
/// its own. Written as a quality 85 JPEG, as the default sheet has them.
pub fn prepare(
    bytes: &[u8],
    source_bleed: f64,
    art_bleed: f64,
    dpi: u32,
) -> Result<(Vec<u8>, u32, u32), Error> {
    let fail = |e: &dyn std::fmt::Display| Error::Internal(format!("art: {e}"));
    let decoded = image::load_from_memory(bytes)
        .map_err(|e| fail(&e))?
        .to_rgba8();
    prepare_pixels(&decoded, source_bleed, art_bleed, dpi)
}

/// The same from pixels already decoded: the JPEG's bytes, then its width and height.
fn prepare_pixels(
    decoded: &image::RgbaImage,
    source_bleed: f64,
    art_bleed: f64,
    dpi: u32,
) -> Result<(Vec<u8>, u32, u32), Error> {
    // Cards are cut square and rounded by hand, so the rounded corners are filled with the border.
    place(
        square_corners(decoded),
        decoded.dimensions(),
        source_bleed,
        art_bleed,
        dpi,
    )
}

/// A picture's RGB bytes with square corners, resized and given its bleed, as a JPEG.
pub(crate) fn place(
    rgb: Vec<u8>,
    (iw, ih): (u32, u32),
    source_bleed: f64,
    art_bleed: f64,
    dpi: u32,
) -> Result<(Vec<u8>, u32, u32), Error> {
    use fast_image_resize::{
        FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer, images::Image,
    };
    let fail = |e: &dyn std::fmt::Display| Error::Internal(format!("art: {e}"));
    let sw = px_round(CARD_W + 2.0 * source_bleed, dpi)?;
    let sh = px_round(CARD_H + 2.0 * source_bleed, dpi)?;
    let src = Image::from_vec_u8(iw, ih, rgb, PixelType::U8x3).map_err(|e| fail(&e))?;
    let mut scaled = Image::new(sw, sh, PixelType::U8x3);
    Resizer::new()
        .resize(
            &src,
            &mut scaled,
            &ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3)),
        )
        .map_err(|e| fail(&e))?;
    let scaled = scaled.into_vec();
    let ow = px_round(CARD_W + 2.0 * art_bleed, dpi)?;
    let oh = px_round(CARD_H + 2.0 * art_bleed, dpi)?;
    let canvas = extend(&scaled, (sw, sh), (ow, oh));
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode(&canvas, ow, oh, image::ExtendedColorType::Rgb8)
        .map_err(|e| fail(&e))?;
    Ok((out, ow, oh))
}

/// How far in from a row's first solid pixel the border's colour is read, past the soft edge.
const BORDER_INSET: u32 = 4;

/// The card made square, as it is cut: in each row, pixels that are see-through, the rounded
/// corners, take the colour of the border a little further in, as if the border ran on to a
/// square corner. Opaque art is left as it is. The result is RGB.
pub fn square_corners(img: &image::RgbaImage) -> Vec<u8> {
    let (w, h) = img.dimensions();
    let mut out = Vec::with_capacity(w as usize * h as usize * 3);
    for y in 0..h {
        let solid = |x: u32| img.get_pixel(x, y)[3] >= 250;
        let left = (0..w).find(|&x| solid(x));
        let right = (0..w).rev().find(|&x| solid(x));
        for x in 0..w {
            let pixel = match (left, right) {
                (Some(l), Some(r)) if x < l => img.get_pixel((l + BORDER_INSET).min(r), y),
                (Some(l), Some(r)) if x > r => {
                    img.get_pixel(r.saturating_sub(BORDER_INSET).max(l), y)
                }
                (Some(_), Some(_)) => img.get_pixel(x, y),
                // A row with nothing solid, which a card does not have: black.
                _ => &image::Rgba([0, 0, 0, 255]),
            };
            out.extend_from_slice(&pixel.0[..3]);
        }
    }
    out
}

/// A Scryfall image with square corners, as a JPEG, for the print preview. A PNG's see-through
/// corners take the border colour; a JPEG has none, so its rounded corner areas take the border
/// colour next to them.
pub fn square_preview(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let fail = |e: &dyn std::fmt::Display| Error::Internal(format!("art: {e}"));
    let decoded = image::load_from_memory(bytes)
        .map_err(|e| fail(&e))?
        .to_rgba8();
    let (w, h) = decoded.dimensions();
    let see_through = decoded.pixels().any(|p| p[3] < 250);
    let rgb = if see_through {
        square_corners(&decoded)
    } else {
        square_jpeg_corners(&decoded)
    };
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
        .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| fail(&e))?;
    Ok(out)
}

/// The arc a JPEG's corner fill replaces outside of. Scryfall's JPG paints light over a corner
/// rounder than the card's own 2.5 mm corner, so the fill must reach past all of it: measured on
/// the cached pictures, the light reaches 25 pixels along an edge and 9 along the diagonal of a
/// 488 pixel wide card, and 4.5 mm of the 63 mm card sits just past both.
const JPEG_CORNER_RADIUS_MM: f64 = 4.5;

/// How far in from that arc the border colour is read, past the light, safely inside the border.
const JPEG_CORNER_SAMPLE_IN: f64 = 2.0;

/// The card made square from art with no see-through corners, a JPEG: each rounded corner area,
/// the arc above and the corner it sits in, takes the border colour next to it, as if the border
/// ran on to a square corner. A corner only ever takes a colour no lighter than it was, so the
/// art inside is left as it is. The result is RGB.
fn square_jpeg_corners(img: &image::RgbaImage) -> Vec<u8> {
    let (w, h) = img.dimensions();
    let (wf, hf) = (f64::from(w) - 1.0, f64::from(h) - 1.0);
    let r = JPEG_CORNER_RADIUS_MM / CARD_W * f64::from(w);
    // The four corner centres, each r in from its corner.
    let centres = [(r, r), (wf - r, r), (r, hf - r), (wf - r, hf - r)];
    let mut out = Vec::with_capacity(w as usize * h as usize * 3);
    for y in 0..h {
        let py = f64::from(y);
        for x in 0..w {
            let px = f64::from(x);
            // The corner square this pixel is in, if any: the corner areas are the parts of the
            // four corner squares past their arcs.
            let corner = centres.iter().copied().find(|&(cx, cy)| {
                let in_square = (if cx < wf / 2.0 { px < cx } else { px > cx })
                    && (if cy < hf / 2.0 { py < cy } else { py > cy });
                let (dx, dy) = (px - cx, py - cy);
                in_square && dx * dx + dy * dy > r * r
            });
            let pixel = match corner {
                Some((cx, cy)) => {
                    // The border colour next to it: a couple of steps in from the arc, the same
                    // way out. The sample lies between the centre and the pixel, both inside the
                    // image, and deep enough to sit past the light, on the border. The fill only
                    // ever takes a corner to a colour no lighter than it was, so a dark mark of
                    // the card at a corner is never painted over by what sits beside the arc.
                    let (dx, dy) = (px - cx, py - cy);
                    let len = (dx * dx + dy * dy).sqrt();
                    let sx = (cx + dx / len * (r - JPEG_CORNER_SAMPLE_IN))
                        .round()
                        .to_u32()
                        .unwrap_or(0);
                    let sy = (cy + dy / len * (r - JPEG_CORNER_SAMPLE_IN))
                        .round()
                        .to_u32()
                        .unwrap_or(0);
                    let own = img.get_pixel(x, y);
                    let next = img.get_pixel(sx, sy);
                    let lum = |p: &image::Rgba<u8>| {
                        (u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2])) / 3
                    };
                    if lum(next) <= lum(own) { next } else { own }
                }
                None => img.get_pixel(x, y),
            };
            out.extend_from_slice(&pixel.0[..3]);
        }
    }
    out
}

/// The image centred on a canvas of another size: cropped where it is larger, and where it is
/// smaller its outer pixels repeated outward.
fn extend(src: &[u8], (sw, sh): (u32, u32), (ow, oh): (u32, u32)) -> Vec<u8> {
    let (sw, sh, ow, oh) = (sw as usize, sh as usize, ow as usize, oh as usize);
    let off_x = (ow.cast_signed() - sw.cast_signed()) / 2;
    let off_y = (oh.cast_signed() - sh.cast_signed()) / 2;
    let clamp = |v: isize, max: usize| v.clamp(0, max.cast_signed() - 1).cast_unsigned();
    let mut out = Vec::with_capacity(ow * oh * 3);
    for y in 0..oh {
        let row = clamp(y.cast_signed() - off_y, sh) * sw * 3;
        for x in 0..ow {
            let at = row + clamp(x.cast_signed() - off_x, sw) * 3;
            out.extend_from_slice(&src[at..at + 3]);
        }
    }
    out
}

/// The sheet the cut file is written with: only the cut path, which the cutter reads without a
/// layer.
fn cut_only_sheet(sheet: &Sheet, cut_only: bool) -> Sheet {
    let mut sheet = sheet.clone();
    if cut_only {
        sheet.page_lines = false;
        sheet.page_numbers = false;
        sheet.guides = false;
        sheet.cutting.cut_layer = true;
    }
    sheet
}

/// The export ends with this once its row is gone, cancelled or deleted with its print: nothing
/// of it is written or counted from there on.
fn cancelled() -> Error {
    Error::Internal("the export was cancelled".into())
}

/// Writes the print, or with `cut_only` the cut file: the same sheets with only the cut path. A
/// cancelled export's writing stops between its sheets, before another is written. `picture`
/// gives a picture's JPEG bytes and its size by its number, asked for one at a time when a
/// sheet first needs it.
pub fn write_pdf<W, P, S>(
    out: W,
    sheet: &Sheet,
    g: &Geometry,
    slots: &[Option<usize>],
    mut picture: P,
    cut_only: bool,
    mut stopped: S,
) -> Result<u64, Error>
where
    W: Write,
    P: FnMut(usize) -> Result<(Vec<u8>, u32, u32), Error>,
    S: FnMut() -> bool,
{
    let io = |e: std::io::Error| Error::Internal(format!("writing the PDF: {e}"));
    let mut w = PdfWriter::new(out).map_err(io)?;
    let (catalog, tree, font, layer) = (w.reserve(), w.reserve(), w.reserve(), w.reserve());
    w.object(
        font,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    )
    .map_err(io)?;
    let spot = &sheet.cutting.cut_spot;
    w.object(layer, &format!("<< /Type /OCG /Name ({spot}) >>"))
        .map_err(io)?;
    let per_sheet = g.cells.len();
    let sheets = slots.len().div_ceil(per_sheet);
    let mut image_ids: HashMap<usize, (usize, String)> = HashMap::new();
    let mut kids = Vec::with_capacity(sheets);
    let cut_sheet = cut_only_sheet(sheet, cut_only);
    for page in 0..sheets {
        if stopped() {
            return Err(cancelled());
        }
        let mut names = Vec::with_capacity(per_sheet);
        let mut used = Vec::new();
        for i in 0..per_sheet {
            let Some(Some(number)) = slots.get(page * per_sheet + i) else {
                names.push(None);
                continue;
            };
            if cut_only {
                names.push(Some(String::new()));
                continue;
            }
            if !image_ids.contains_key(number) {
                // Each distinct image is written once, the first time a sheet uses it.
                let id = w.reserve();
                let (data, iw, ih) = picture(*number)?;
                w.stream(
                    id,
                    &format!(
                        "/Type /XObject /Subtype /Image /Width {iw} /Height {ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"
                    ),
                    &data,
                )
                .map_err(io)?;
                image_ids.insert(*number, (id, format!("Im{id}")));
            }
            let (id, name) = &image_ids[number];
            used.push(format!("/{name} {id} 0 R"));
            names.push(Some(name.clone()));
        }
        let content = if cut_only {
            let paths = cut_paths(&cut_sheet, g, &names);
            format!("q /Cut CS 1 SCN {CUT_LINE_PT} w {paths} S Q")
        } else {
            page_content(sheet, g, &names, page, sheets)
        };
        let content_id = w.reserve();
        w.stream(content_id, "", content.as_bytes()).map_err(io)?;
        used.sort();
        used.dedup();
        let page_id = w.reserve();
        w.object(
            page_id,
            &format!(
                "<< /Type /Page /Parent {tree} 0 R /MediaBox [0 0 {} {}] /Contents {content_id} 0 R \
                 /Resources << /Font << /F1 {font} 0 R >> /XObject << {} >> \
                 /ColorSpace << /Cut [/Separation /{spot} /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>] >> \
                 /Properties << /OCcut {layer} 0 R >> >> >>",
                num(pt(sheet.page_width_mm)),
                num(pt(sheet.page_height_mm)),
                used.join(" ")
            ),
        )
        .map_err(io)?;
        kids.push(format!("{page_id} 0 R"));
    }
    w.object(
        tree,
        &format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            kids.len()
        ),
    )
    .map_err(io)?;
    w.object(
        catalog,
        &format!(
            "<< /Type /Catalog /Pages {tree} 0 R /OCProperties << /OCGs [{layer} 0 R] /D << /Order [{layer} 0 R] >> >> >>"
        ),
    )
    .map_err(io)?;
    let size = w.finish(catalog).map_err(io)?;
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use crate::presets::Cutting;

    /// Within a hundredth of a millimetre, for values in points.
    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < pt(0.01)
    }

    /// The page line sheet: 1 mm bleed, 2.5 mm gaps and 1200 DPI, the format before the default
    /// sheet.
    fn page_line_sheet() -> Sheet {
        Sheet {
            bleed_mm: 1.0,
            gap_x_mm: 2.5,
            gap_y_mm: 2.5,
            dpi: 1200,
            page_lines: true,
            page_numbers: true,
            guides: false,
            ..Sheet::default()
        }
    }

    #[test]
    fn the_default_sheet_matches_its_reference_file() {
        // Measured from the reference PDF for the default sheet, in points from the bottom left:
        // every image 189.92 by 260.79 (67 by 92 mm), the first at 73.70, 1057.32.
        let s = Sheet::default();
        let g = geometry(&s);
        let images: Vec<Option<String>> = (0..20).map(|i| Some(format!("Im{i}"))).collect();
        let content = page_content(&s, &g, &images, 0, 1);
        let first = content.lines().find(|l| l.contains("/Im0 Do")).unwrap();
        let n: Vec<f64> = first
            .split_whitespace()
            .skip(1)
            .take(6)
            .map(|v| v.parse().unwrap())
            .collect();
        assert!(close(n[0], 189.9213) && close(n[3], 260.7874), "{first}");
        assert!(close(n[4], 73.7008) && close(n[5], 1057.3228), "{first}");
        // No page lines, numbers or marks; 160 ticks, 8 a card.
        assert!(
            !content.contains("Tj") && !content.contains(" re"),
            "{content}"
        );
        let ticks = content
            .lines()
            .find(|l| l.contains(" RG ") && l.contains(" m "))
            .unwrap_or_default();
        assert_eq!(ticks.matches(" m ").count(), 160, "{ticks}");
        // The first card's trim is at 28, 7 mm. Outside the grid a tick runs 3 mm, from 0.5 mm
        // off the corner; towards the next card only to its bleed, 1.5 mm.
        let lines = tick_lines((28.0, 7.0), &s, tick_reach(&s, 0));
        let has = |from: (f64, f64), to: (f64, f64)| {
            lines.iter().any(|l| {
                let c = |a: (f64, f64), b: (f64, f64)| {
                    (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9
                };
                c(l[0], from) && c(l[1], to)
            })
        };
        assert!(has((27.5, 7.0), (24.5, 7.0)), "{lines:?}");
        assert!(has((28.0, 6.5), (28.0, 3.5)), "{lines:?}");
        assert!(has((91.5, 7.0), (93.0, 7.0)), "{lines:?}");
        assert!(has((28.0, 95.5), (28.0, 97.0)), "{lines:?}");
    }

    #[test]
    fn the_page_line_sheet_matches_its_file() {
        // Measured from the reference PDF for the page line sheet, in points from the bottom left.
        let s = page_line_sheet();
        let g = geometry(&s);
        let images: Vec<Option<String>> = (0..20).map(|i| Some(format!("Im{i}"))).collect();
        let content = page_content(&s, &g, &images, 0, 6);
        let first = content.lines().find(|l| l.contains("/Im0 Do")).unwrap();
        let n: Vec<f64> = first
            .split_whitespace()
            .skip(1)
            .take(6)
            .map(|v| v.parse().unwrap())
            .collect();
        // Page line sheet: 184.26 0 0 255.12 at 74.4, 1062.96 (it rounds to hundredths of a point).
        assert!(close(n[0], 184.26) && close(n[3], 255.12), "{first}");
        assert!(
            (n[4] - 74.40).abs() < 0.03 && (n[5] - 1062.96).abs() < 0.04,
            "{first}"
        );
        // Page lines on the trims: the sheet's first vertical is at 77.22 points.
        assert!(close(pt(g.lines_x[0]), 77.22), "{}", pt(g.lines_x[0]));
        assert_eq!((g.lines_x.len(), g.lines_y.len()), (8, 10));
        // The page number, centred, where the file places it: 439.53, 7.08.
        assert!(
            content.contains("1 0 0 1 439.5333 7.0866 Tm <5020312F36> Tj"),
            "{content}"
        );
    }

    #[test]
    fn cells_are_the_default_size_in_pixels() {
        // Page line sheet's cells at 1200 DPI, and the default sheet's at 600: 1583 by 2173.
        assert_eq!(px_round(65.0, 1200).unwrap(), 3071);
        assert_eq!(px_round(90.0, 1200).unwrap(), 4252);
        assert_eq!(px_round(67.0, 600).unwrap(), 1583);
        assert_eq!(px_round(92.0, 600).unwrap(), 2173);
    }

    #[test]
    fn every_corner_of_the_cut_path_curves_the_same_way() {
        let path = rounded_trim(10.0, 20.0, 470.0);
        let numbers: Vec<f64> = path
            .split(' ')
            .filter_map(|part| part.parse().ok())
            .collect();
        let (left, right) = (pt(10.0), pt(10.0 + CARD_W));
        let (top, bottom) = (pt(470.0 - 20.0), pt(470.0 - 20.0 - CARD_H));
        let points: Vec<(f64, f64)> = numbers.chunks(2).map(|p| (p[0], p[1])).collect();
        assert_eq!(points.len(), 17);
        // Turned half round the card's middle, the path passes through the same points.
        for &(x, y) in &points {
            assert!(
                points
                    .iter()
                    .any(|&(px, py)| close(px, left + right - x) && close(py, top + bottom - y)),
                "{x} {y}"
            );
        }
    }

    #[test]
    fn extending_repeats_the_edge_and_cropping_centres() {
        // A 2 by 1 image, red then blue, on a 4 by 1 canvas.
        let src = [255, 0, 0, 0, 0, 255];
        let out = extend(&src, (2, 1), (4, 1));
        assert_eq!(out, [255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
        assert_eq!(extend(&out, (4, 1), (2, 1)), src);
    }

    #[test]
    fn rounded_corners_take_the_border_colour() {
        // A 10 by 2 card: a silver border with see-through corners on the first row.
        let silver = image::Rgba([180, 180, 190, 255]);
        let clear = image::Rgba([255, 255, 255, 0]);
        let mut img = image::RgbaImage::from_pixel(10, 2, silver);
        img.put_pixel(0, 0, clear);
        img.put_pixel(1, 0, clear);
        img.put_pixel(9, 0, clear);
        let rgb = square_corners(&img);
        assert_eq!(&rgb[0..3], &[180, 180, 190]);
        assert_eq!(&rgb[3..6], &[180, 180, 190]);
        assert_eq!(&rgb[27..30], &[180, 180, 190]);
        assert!(rgb.chunks(3).all(|p| p == [180, 180, 190]));
    }

    /// A card 252 by 352, four pixels to the millimetre: its corners are 10 pixels wide.
    fn card_image() -> image::RgbaImage {
        image::RgbaImage::from_pixel(252, 352, image::Rgba([200, 180, 160, 255]))
    }

    /// Paints the four corner areas with the colour, as the light of a cutout reaching a corner
    /// would: the parts of the four corner squares of `radius` pixels past their arcs.
    fn paint_corners(img: &mut image::RgbaImage, radius: u32, colour: image::Rgba<u8>) {
        let (cw, ch) = (img.width() - 1, img.height() - 1);
        let r = i64::from(radius);
        for row in 0..radius {
            for col in 0..radius {
                let (dx, dy) = (i64::from(col) - r, i64::from(row) - r);
                if dx * dx + dy * dy <= r * r {
                    continue;
                }
                img.put_pixel(col, row, colour);
                img.put_pixel(cw - col, row, colour);
                img.put_pixel(col, ch - row, colour);
                img.put_pixel(cw - col, ch - row, colour);
            }
        }
    }

    #[test]
    fn the_jpeg_corner_areas_take_the_border_next_to_them() {
        let mut img = card_image();
        // The light Scryfall paints over a rounded corner, as it reaches the corners.
        let cutout = image::Rgba([250, 250, 252, 255]);
        // The card is 252 by 352, so the fill's arc sits 18 pixels in from each corner.
        paint_corners(&mut img, 18, cutout);
        let rgb = square_jpeg_corners(&img);
        let px = |x: u32, y: u32| {
            [
                rgb[(y * 252 + x) as usize * 3],
                rgb[(y * 252 + x) as usize * 3 + 1],
                rgb[(y * 252 + x) as usize * 3 + 2],
            ]
        };
        // No light is left: every corner area took the border colour next to it.
        assert!(!rgb.chunks(3).any(|p| p == [250, 250, 252]));
        assert_eq!(px(0, 0), [200, 180, 160]);
        assert_eq!(px(251, 0), [200, 180, 160]);
        assert_eq!(px(0, 351), [200, 180, 160]);
        assert_eq!(px(251, 351), [200, 180, 160]);
        // The middle is untouched.
        assert_eq!(px(126, 176), [200, 180, 160]);
    }

    #[test]
    fn a_corner_takes_what_is_next_to_it() {
        // The top half a border, the bottom half art: with the corner areas painted light, the
        // top corners take the border, the bottom corners the art next to them.
        let mut img = card_image();
        let art = image::Rgba([10, 200, 10, 255]);
        for y in 176..352 {
            for x in 0..252 {
                img.put_pixel(x, y, art);
            }
        }
        paint_corners(&mut img, 18, image::Rgba([250, 250, 252, 255]));
        let rgb = square_jpeg_corners(&img);
        let px = |x: u32, y: u32| {
            [
                rgb[(y * 252 + x) as usize * 3],
                rgb[(y * 252 + x) as usize * 3 + 1],
                rgb[(y * 252 + x) as usize * 3 + 2],
            ]
        };
        assert_eq!(px(0, 0), [200, 180, 160]);
        assert_eq!(px(251, 0), [200, 180, 160]);
        assert_eq!(px(0, 351), [10, 200, 10]);
        assert_eq!(px(251, 351), [10, 200, 10]);
    }

    #[test]
    fn a_dark_mark_at_a_corner_is_left_alone() {
        // A dark mark of the card at a corner is darker than the light beside it: the fill only
        // takes a corner to a colour no lighter, so the mark stays.
        let mut img = card_image();
        paint_corners(&mut img, 18, image::Rgba([250, 250, 252, 255]));
        let mark = image::Rgba([30, 30, 34, 255]);
        for y in 0..6 {
            for x in 0..6 {
                img.put_pixel(x, y, mark);
            }
        }
        let rgb = square_jpeg_corners(&img);
        let px = |x: u32, y: u32| {
            [
                rgb[(y * 252 + x) as usize * 3],
                rgb[(y * 252 + x) as usize * 3 + 1],
                rgb[(y * 252 + x) as usize * 3 + 2],
            ]
        };
        // The mark is still dark, and the light around it took the border.
        assert_eq!(px(1, 1), [30, 30, 34]);
        assert_eq!(px(4, 2), [30, 30, 34]);
        assert_eq!(px(15, 0), [200, 180, 160]);
        assert_eq!(px(0, 15), [200, 180, 160]);
    }

    /// Encodes an image as a JPEG.
    fn to_jpeg_bytes(img: &image::RgbaImage) -> Vec<u8> {
        let (w, h) = img.dimensions();
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95)
            .encode(
                &image::DynamicImage::ImageRgba8(img.clone()).to_rgb8(),
                w,
                h,
                image::ExtendedColorType::Rgb8,
            )
            .unwrap();
        out
    }

    #[test]
    fn the_preview_fills_the_corners_of_a_jpeg_and_a_png() {
        use image::ImageEncoder;
        let mut img = card_image();
        // The light Scryfall paints over a rounded corner, as it reaches the corners.
        paint_corners(&mut img, 18, image::Rgba([250, 250, 252, 255]));
        // A JPEG has no see-through corners, and its corner areas are filled all the same.
        let out = square_preview(&to_jpeg_bytes(&img)).unwrap();
        assert_eq!(&out[0..3], &[0xFF, 0xD8, 0xFF]);
        let back = image::load_from_memory(&out).unwrap().to_rgba8();
        let corner = back.get_pixel(1, 1);
        // JPEG is lossy: the corner took the border colour, near enough.
        for (got, want) in corner.0.iter().copied().zip([200u8, 180, 160]) {
            assert!((i16::from(got) - i16::from(want)).abs() <= 10, "{corner:?}");
        }
        // A PNG's see-through corners are filled as before.
        let mut png_img = card_image();
        for y in 0..10 {
            for x in 0..10 {
                png_img.put_pixel(x, y, image::Rgba([0, 0, 0, 0]));
            }
        }
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&png_img, 252, 352, image::ExtendedColorType::Rgba8)
            .unwrap();
        let out = square_preview(&png).unwrap();
        assert_eq!(&out[0..3], &[0xFF, 0xD8, 0xFF]);
        let back = image::load_from_memory(&out).unwrap().to_rgba8();
        let corner = back.get_pixel(1, 1);
        for (got, want) in corner.0.iter().copied().zip([200u8, 180, 160]) {
            assert!((i16::from(got) - i16::from(want)).abs() <= 10, "{corner:?}");
        }
    }

    #[test]
    fn the_fill_covers_the_light_corner_scryfall_paints() {
        // The measured shape, the worst of the cached pictures: a JPG paints light over a corner
        // rounder than the card's own, out to a circle 34 pixels in from the corner of a 488
        // pixel wide card, the light reaching 25 pixels along an edge and 9 along the diagonal.
        // The fill must leave none of it, and the corner it leaves must be the border.
        let (cw, ch) = (488u32, 680u32);
        let border = image::Rgba([20, 20, 24, 255]);
        let light = image::Rgba([250, 250, 250, 255]);
        let mut img = image::RgbaImage::from_pixel(cw, ch, border);
        // Light outside the circle, on the corner's side of it, in each of the four corners.
        for &(left, top) in &[(true, true), (false, true), (true, false), (false, false)] {
            for row in 0..34u32 {
                for col in 0..34u32 {
                    let (dx, dy) = (i64::from(col) - 34, i64::from(row) - 34);
                    if dx * dx + dy * dy <= 35 * 35 {
                        continue;
                    }
                    let col = if left { col } else { 487 - col };
                    let row = if top { row } else { 679 - row };
                    img.put_pixel(col, row, light);
                }
            }
        }
        let rgb = square_jpeg_corners(&img);
        let px = |col: u32, row: u32| {
            [
                rgb[(row * cw + col) as usize * 3],
                rgb[(row * cw + col) as usize * 3 + 1],
                rgb[(row * cw + col) as usize * 3 + 2],
            ]
        };
        // No light is left in the corner windows, and the corner tip took the border.
        for &(left, top) in &[(true, true), (false, true), (true, false), (false, false)] {
            for row in 0..48u32 {
                for col in 0..48u32 {
                    let col = if left { col } else { 487 - col };
                    let row = if top { row } else { 679 - row };
                    let p = px(col, row);
                    let lum = (u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2])) / 3;
                    assert!(lum <= 160, "light left at ({col},{row}): {p:?}");
                }
            }
        }
        assert_eq!(px(0, 0), [20, 20, 24]);
        assert_eq!(px(487, 0), [20, 20, 24]);
        assert_eq!(px(0, 679), [20, 20, 24]);
        assert_eq!(px(487, 679), [20, 20, 24]);
    }

    #[test]
    fn filling_gaps_grows_the_art_only() {
        let mut s = page_line_sheet();
        s.cutting.fill_gaps = true;
        let g = geometry(&s);
        assert!(close(g.art_bleed, 2.25));
        assert!(close(g.lines_x[0], geometry(&page_line_sheet()).lines_x[0]));
    }

    /// Every offset in the cross-reference table points at its object.
    fn offsets_point_at_their_objects(bytes: &[u8]) {
        // The trailer's startxref gives the table's byte place; the pictures are binary, so this
        // reads bytes, not a lossy string whose positions would have shifted.
        let marker = b"startxref\n";
        let at = bytes
            .windows(marker.len())
            .rposition(|w| w == marker)
            .unwrap()
            + marker.len();
        let rest = &bytes[at..];
        let nl = rest.iter().position(|&b| b == b'\n').unwrap();
        let table_at: usize = std::str::from_utf8(&rest[..nl])
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // The table and its trailer are plain text.
        let text = std::str::from_utf8(&bytes[table_at..]).unwrap();
        let mut lines = text.lines();
        assert_eq!(lines.next(), Some("xref"));
        let count: usize = lines
            .next()
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        // The free entry, then one line per object.
        lines.next();
        for (id, line) in lines.take(count - 1).enumerate() {
            let at: usize = line[..10].parse().unwrap();
            assert!(
                bytes[at..].starts_with(format!("{} 0 obj", id + 1).as_bytes()),
                "{line}"
            );
        }
    }

    #[test]
    fn a_small_print_is_written_whole_and_cut() {
        let sheet = Sheet {
            columns: 2,
            rows: 2,
            page_numbers: true,
            cutting: Cutting {
                cut_layer: true,
                ..Cutting::default()
            },
            ..Sheet::default()
        };
        // Four cells: the first picture in two of them, the second in one, the last cell empty.
        let slots: Vec<Option<usize>> = vec![Some(0), Some(1), Some(0), None];
        // Two small pictures, made here.
        let pictures = [
            image::RgbaImage::from_pixel(8, 8, image::Rgba([220, 40, 40, 255])),
            image::RgbaImage::from_pixel(8, 8, image::Rgba([40, 40, 220, 255])),
        ];
        let mut asked: Vec<usize> = Vec::new();
        let mut picture = |number: usize| -> Result<(Vec<u8>, u32, u32), Error> {
            asked.push(number);
            Ok((to_jpeg_bytes(&pictures[number]), 8, 8))
        };
        let g = geometry(&sheet);
        // The whole print, once; then the cut file, once: the same sheets with only the cut
        // path.
        let mut whole = Vec::new();
        let size = write_pdf(&mut whole, &sheet, &g, &slots, &mut picture, false, || {
            false
        })
        .unwrap();
        let mut cut = Vec::new();
        let cut_size =
            write_pdf(&mut cut, &sheet, &g, &slots, &mut picture, true, || false).unwrap();
        // A stop function that answers true gives the cancelled error.
        let mut halted = Vec::new();
        let err = write_pdf(&mut halted, &sheet, &g, &slots, &mut picture, false, || {
            true
        })
        .unwrap_err();
        // Each picture was asked for once, however many cells use it; the cut file and the
        // stopped writing asked for none.
        asked.sort_unstable();
        assert_eq!(asked, [0, 1]);
        assert_eq!(size, whole.len() as u64);
        assert_eq!(cut_size, cut.len() as u64);
        assert!(matches!(err, Error::Internal(_)), "{err:?}");
        assert_eq!(err.to_string(), "the export was cancelled");
        // Every offset in the cross-reference table points at its object.
        offsets_point_at_their_objects(&whole);
        offsets_point_at_their_objects(&cut);
    }
}
