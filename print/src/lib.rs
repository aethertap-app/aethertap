#![forbid(unsafe_code)]

//! The rules of a printed sheet: the sheet's settings and their defaults, the geometry of a
//! sheet, and the PDF a print becomes. It works on bytes in memory and on any `std::io::Write`,
//! with no server, clock, threads or operating system in it, so the same code can run on the
//! server, in the browser and in the app.

pub mod enlarge;
pub mod error;
pub mod export;
pub mod pdf;
pub mod presets;
