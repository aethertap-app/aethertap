//! The printing code as the browser calls it, from a worker: bytes and tiles cross through
//! buffers both sides see, the page's side being `web/src/lib/print-code.ts`. Everything here
//! runs on the worker's one thread, one call after another.

use std::io::{BufWriter, Write};
use std::sync::Mutex;

use aethertap_print::enlarge::{Enlarging, TILE_OUT};
use aethertap_print::error::Error;
use aethertap_print::export::{geometry, prepare, write_pdf};
use aethertap_print::presets::Sheet;

#[link(wasm_import_module = "page")]
unsafe extern "C" {
    /// The size in bytes of a prepared picture, by its number.
    fn picture_len(number: u32) -> u32;
    fn picture_width(number: u32) -> u32;
    fn picture_height(number: u32) -> u32;
    /// Copies a prepared picture's bytes to `to`, which holds as many as `picture_len` said.
    fn picture_read(number: u32, to: *mut u8);
    /// Takes the next bytes of the PDF.
    fn written(from: *const u8, len: usize);
}

struct State {
    /// What the page hands over, and what it is answered: a picture, or the words of an error.
    input: Vec<u8>,
    output: Vec<u8>,
    size: (u32, u32),
    sheet: Option<Sheet>,
    enlarging: Option<Enlarging>,
    tile: Vec<f32>,
    made: Vec<f32>,
}

static STATE: Mutex<State> = Mutex::new(State {
    input: Vec::new(),
    output: Vec::new(),
    size: (0, 0),
    sheet: None,
    enlarging: None,
    tile: Vec::new(),
    made: Vec::new(),
});

fn with<T>(run: impl FnOnce(&mut State) -> T) -> T {
    run(&mut STATE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner))
}

/// 1 when it went well; 0 with the error's words in the output.
fn answer(run: impl FnOnce(&mut State) -> Result<(), Error>) -> u32 {
    with(|s| match run(s) {
        Ok(()) => 1,
        Err(e) => {
            s.output = e.to_string().into_bytes();
            0
        }
    })
}

fn sheet(s: &State) -> Result<Sheet, Error> {
    s.sheet
        .clone()
        .ok_or_else(|| Error::Internal("no sheet".into()))
}

fn parsed<T: serde::de::DeserializeOwned>(json: &[u8]) -> Result<T, Error> {
    serde_json::from_slice(json).map_err(|e| Error::Internal(e.to_string()))
}

/// Room for the next call's input.
#[unsafe(no_mangle)]
pub extern "C" fn input(len: usize) -> *mut u8 {
    with(|s| {
        s.input = vec![0; len];
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    with(|s| s.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_len() -> usize {
    with(|s| s.output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_width() -> u32 {
    with(|s| s.size.0)
}

#[unsafe(no_mangle)]
pub extern "C" fn output_height() -> u32 {
    with(|s| s.size.1)
}

/// The sheet everything after it is for, as JSON.
#[unsafe(no_mangle)]
pub extern "C" fn set_sheet() -> u32 {
    answer(|s| {
        s.sheet = Some(parsed(&std::mem::take(&mut s.input))?);
        Ok(())
    })
}

/// A picture as it was downloaded, made ready for the sheet; its JPEG is the output.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_art(bleed_um: u32) -> u32 {
    answer(|s| {
        let sheet = sheet(s)?;
        let bytes = std::mem::take(&mut s.input);
        let bleed = f64::from(bleed_um) / 1000.0;
        let (jpeg, w, h) = prepare(&bytes, bleed, geometry(&sheet).art_bleed, sheet.dpi)?;
        (s.output, s.size) = (jpeg, (w, h));
        Ok(())
    })
}

/// Starts making a picture larger, and then ready.
#[unsafe(no_mangle)]
pub extern "C" fn enlarge_art(bleed_um: u32) -> u32 {
    answer(|s| {
        let sheet = sheet(s)?;
        let bytes = std::mem::take(&mut s.input);
        s.enlarging = Some(Enlarging::new(
            &bytes,
            sheet.ai.double_pass,
            f64::from(bleed_um) / 1000.0,
            geometry(&sheet).art_bleed,
            sheet.dpi,
        )?);
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn tiles_left() -> usize {
    with(|s| s.enlarging.as_ref().map_or(0, Enlarging::left))
}

/// The next tile, for the model.
#[unsafe(no_mangle)]
pub extern "C" fn tile() -> *const f32 {
    with(|s| {
        s.tile = s.enlarging.as_ref().map_or_default(Enlarging::tile);
        s.tile.as_ptr()
    })
}

/// Room for what the model made of the tile.
#[unsafe(no_mangle)]
pub extern "C" fn made() -> *mut f32 {
    with(|s| {
        s.made.resize(3 * TILE_OUT * TILE_OUT, 0.0);
        s.made.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn accept_tile() -> u32 {
    answer(|s| match s.enlarging.as_mut() {
        Some(enlarging) => enlarging.accept(&s.made),
        None => Err(Error::Internal("nothing is being upscaled".into())),
    })
}

/// The larger picture, made ready for the sheet; its JPEG is the output.
#[unsafe(no_mangle)]
pub extern "C" fn enlarged_art() -> u32 {
    answer(|s| {
        let enlarging = s
            .enlarging
            .take()
            .ok_or_else(|| Error::Internal("nothing is being upscaled".into()))?;
        let (jpeg, w, h) = enlarging.finish()?;
        (s.output, s.size) = (jpeg, (w, h));
        Ok(())
    })
}

struct Page;

impl Write for Page {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        // SAFETY: the page reads the bytes before it returns, and they live until then.
        unsafe { written(bytes.as_ptr(), bytes.len()) };
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Writes the PDF, or the cut file. The input is each slot's picture number, null for an empty
/// slot; the pictures are asked for one at a time and the PDF is handed over as it is written.
#[unsafe(no_mangle)]
pub extern "C" fn write_file(cut_only: u32) -> u32 {
    let (slots, sheet) = with(|s| (std::mem::take(&mut s.input), sheet(s)));
    // Nothing of the state is held while the page is asked for pictures.
    let run = || {
        let (slots, sheet): (Vec<Option<usize>>, Sheet) = (parsed(&slots)?, sheet?);
        write_pdf(
            BufWriter::with_capacity(1 << 20, Page),
            &sheet,
            &geometry(&sheet),
            &slots,
            |number| {
                let number = u32::try_from(number).unwrap_or(u32::MAX);
                // SAFETY: the page writes as many bytes as it said the picture has.
                unsafe {
                    let mut bytes = vec![0; picture_len(number) as usize];
                    picture_read(number, bytes.as_mut_ptr());
                    Ok((bytes, picture_width(number), picture_height(number)))
                }
            },
            cut_only != 0,
            || false,
        )
        .map(|_| ())
    };
    let outcome = run();
    answer(|_| outcome)
}
