//! Making a picture larger with the upscaling model, a tile at a time. The model runs elsewhere,
//! on whatever the server, the browser or the app has for it; cutting the tiles, joining what
//! comes back and the size it is kept at are the same for all three.

use crate::error::Error;
use crate::export::{CARD_W, place, px_round, square_corners};
use num_traits::ToPrimitive;

/// Pixels of art per tile, and the context added around it so tiles join without seams.
const TILE: usize = 128;
const PAD: usize = 12;
/// How many times larger the model makes a picture.
const SCALE: usize = 4;
/// The width and height of what the model takes, three planes of 0 to 1.
pub const TILE_IN: usize = TILE + 2 * PAD;
/// The width and height of what it answers with, three planes too.
pub const TILE_OUT: usize = TILE_IN * SCALE;

/// Up to this many pixels an enlarged picture is kept whole. A larger one, a sharp scan made
/// larger still, is kept no larger than its print needs, or it would not fit in memory.
const KEPT_WHOLE: usize = 40_000_000;

/// One picture being made larger: ask for a tile, give back what the model made of it, until
/// there are none left.
pub struct Enlarging {
    /// The picture as it is, RGB with square corners.
    art: Vec<u8>,
    width: usize,
    height: usize,
    /// The larger picture so far, each of its pixels the average of `averaged` by `averaged` of
    /// the model's.
    larger: Vec<u8>,
    averaged: usize,
    /// The tile to do next, counted row by row.
    at: usize,
    /// Whether the first of two passes is the one going on.
    again: bool,
    /// What `finish` places it on the sheet with.
    source_bleed: f64,
    art_bleed: f64,
    dpi: u32,
}

impl Enlarging {
    /// Starts on a picture as it was downloaded. Two passes, `double`, run the model, bring the
    /// result back to the picture's own size and run it again, for more detail.
    pub fn new(
        bytes: &[u8],
        double: bool,
        source_bleed: f64,
        art_bleed: f64,
        dpi: u32,
    ) -> Result<Self, Error> {
        let decoded = image::load_from_memory(bytes)
            .map_err(|e| Error::Internal(format!("art: {e}")))?
            .to_rgba8();
        let (width, height) = (decoded.width() as usize, decoded.height() as usize);
        let mut enlarging = Self {
            art: square_corners(&decoded),
            width,
            height,
            larger: Vec::new(),
            averaged: 1,
            at: 0,
            again: double,
            source_bleed,
            art_bleed,
            dpi,
        };
        enlarging.begin_pass()?;
        Ok(enlarging)
    }

    fn begin_pass(&mut self) -> Result<(), Error> {
        self.at = 0;
        self.averaged = if self.again {
            // The first of two passes comes back to the picture's own size.
            SCALE
        } else {
            averaged((self.width, self.height), self.source_bleed, self.dpi)?
        };
        let (w, h) = self.larger_size();
        self.larger = vec![0; w * h * 3];
        Ok(())
    }

    fn larger_size(&self) -> (usize, usize) {
        let times = SCALE / self.averaged;
        (self.width * times, self.height * times)
    }

    fn tiles_a_pass(&self) -> usize {
        self.width.div_ceil(TILE) * self.height.div_ceil(TILE)
    }

    /// How many tiles are left, over every pass.
    pub fn left(&self) -> usize {
        self.tiles_a_pass() - self.at + if self.again { self.tiles_a_pass() } else { 0 }
    }

    /// Where the tile being done starts in the picture.
    fn corner(&self) -> (usize, usize) {
        let across = self.width.div_ceil(TILE);
        (self.at % across * TILE, self.at / across * TILE)
    }

    /// The next tile for the model, the picture's edge repeated past it so every tile has the
    /// same size: `TILE_IN` by `TILE_IN` reds, then greens, then blues.
    pub fn tile(&self) -> Vec<f32> {
        let (tx, ty) = self.corner();
        let mut input = vec![0.0; 3 * TILE_IN * TILE_IN];
        for y in 0..TILE_IN {
            let sy = (ty + y).saturating_sub(PAD).min(self.height - 1);
            for x in 0..TILE_IN {
                let sx = (tx + x).saturating_sub(PAD).min(self.width - 1);
                let from = (sy * self.width + sx) * 3;
                for plane in 0..3 {
                    input[(plane * TILE_IN + y) * TILE_IN + x] =
                        f32::from(self.art[from + plane]) / 255.0;
                }
            }
        }
        input
    }

    /// Takes what the model made of the tile, `TILE_OUT` by `TILE_OUT` in three planes, and goes
    /// on to the next one. Only the tile's own pixels are kept: around them was context.
    pub fn accept(&mut self, made: &[f32]) -> Result<(), Error> {
        if made.len() != 3 * TILE_OUT * TILE_OUT || self.left() == 0 {
            return Err(Error::Internal("upscaling: not a tile".into()));
        }
        let (tx, ty) = self.corner();
        let by = self.averaged;
        let area = (by * by).to_f32().unwrap_or(1.0);
        let times = SCALE / by;
        let (width, _) = self.larger_size();
        for y in 0..TILE.min(self.height - ty) * times {
            for x in 0..TILE.min(self.width - tx) * times {
                let to = ((ty * times + y) * width + tx * times + x) * 3;
                for plane in 0..3 {
                    let mut sum = 0.0;
                    for v in 0..by {
                        let row = (plane * TILE_OUT + PAD * SCALE + y * by + v) * TILE_OUT;
                        let from = row + PAD * SCALE + x * by;
                        sum += made[from..from + by]
                            .iter()
                            .map(|p| p.clamp(0.0, 1.0))
                            .sum::<f32>();
                    }
                    self.larger[to + plane] = byte(sum / area);
                }
            }
        }
        self.at += 1;
        if self.again && self.at == self.tiles_a_pass() {
            self.art = std::mem::take(&mut self.larger);
            self.again = false;
            self.begin_pass()?;
        }
        Ok(())
    }

    /// The larger picture placed on the sheet as `export::prepare` places one: a JPEG, its width
    /// and its height.
    pub fn finish(self) -> Result<(Vec<u8>, u32, u32), Error> {
        if self.left() > 0 {
            return Err(Error::Internal("upscaling: tiles are left".into()));
        }
        let (w, h) = self.larger_size();
        let size =
            |n: usize| u32::try_from(n).map_err(|_| Error::Internal("upscaling: too large".into()));
        let (w, h) = (size(w)?, size(h)?);
        place(
            self.larger,
            (w, h),
            self.source_bleed,
            self.art_bleed,
            self.dpi,
        )
    }
}

/// How many of the model's pixels, across and down, make one that is kept.
fn averaged((width, height): (usize, usize), source_bleed: f64, dpi: u32) -> Result<usize, Error> {
    if width * SCALE * height * SCALE <= KEPT_WHOLE {
        return Ok(1);
    }
    let needed = px_round(CARD_W + 2.0 * source_bleed, dpi)? as usize;
    Ok([4, 2]
        .into_iter()
        .find(|by| width * SCALE / by >= needed)
        .unwrap_or(1))
}

/// 0 to 1 as a byte, to the nearest.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn byte(value: f32) -> u8 {
    (value * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a model that only repeats each pixel would answer.
    fn repeated(tile: &[f32]) -> Vec<f32> {
        let mut made = vec![0.0; 3 * TILE_OUT * TILE_OUT];
        for plane in 0..3 {
            for y in 0..TILE_OUT {
                for x in 0..TILE_OUT {
                    made[(plane * TILE_OUT + y) * TILE_OUT + x] =
                        tile[(plane * TILE_IN + y / SCALE) * TILE_IN + x / SCALE];
                }
            }
        }
        made
    }

    /// A picture whose every pixel tells where it is.
    fn picture(w: u32, h: u32) -> (image::RgbImage, Vec<u8>) {
        let art = image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([x, y, x + y].map(|v| u8::try_from(v % 251).unwrap()))
        });
        let mut png = std::io::Cursor::new(Vec::new());
        art.write_to(&mut png, image::ImageFormat::Png).unwrap();
        (art, png.into_inner())
    }

    #[test]
    fn the_tiles_join_into_the_whole_picture_with_no_seam() {
        for double in [false, true] {
            let (art, png) = picture(300, 200);
            let mut enlarging = Enlarging::new(&png, double, 0.0, 0.0, 600).unwrap();
            assert_eq!(enlarging.left(), if double { 12 } else { 6 });
            assert!(enlarging.accept(&[0.0; 3]).is_err());
            while enlarging.left() > 0 {
                let made = repeated(&enlarging.tile());
                enlarging.accept(&made).unwrap();
            }
            assert_eq!(enlarging.larger_size(), (1200, 800));
            for (at, made) in (0u32..).zip(enlarging.larger.chunks(3)) {
                let was = art.get_pixel(at % 1200 / 4, at / 1200 / 4);
                assert_eq!(made, was.0, "{at}");
            }
        }
    }

    #[test]
    fn a_sharp_scan_is_kept_no_larger_than_its_print_needs() {
        // An 800 DPI scan with its bleed, 69.35 mm wide: 3276 pixels at 1200 DPI, 6553 at 2400.
        assert_eq!(averaged((3288, 4488), 3.175, 1200).unwrap(), 4);
        assert_eq!(averaged((3288, 4488), 3.175, 2400).unwrap(), 2);
        // A Scryfall picture is kept whole, as large as the model makes it.
        assert_eq!(averaged((745, 1040), 0.0, 600).unwrap(), 1);
    }

    #[test]
    fn it_finishes_only_with_every_tile_and_at_the_prints_size() {
        let (_, png) = picture(130, 100);
        let mut enlarging = Enlarging::new(&png, false, 0.0, 2.0, 600).unwrap();
        assert!(
            Enlarging::new(&png, false, 0.0, 2.0, 600)
                .unwrap()
                .finish()
                .is_err()
        );
        while enlarging.left() > 0 {
            let made = repeated(&enlarging.tile());
            enlarging.accept(&made).unwrap();
        }
        let (jpeg, w, h) = enlarging.finish().unwrap();
        // 67 by 92 mm at 600 DPI.
        assert_eq!((w, h), (1583, 2173));
        assert_eq!(&jpeg[..2], [0xFF, 0xD8]);
    }
}
