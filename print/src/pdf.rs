//! A small PDF writer that appends each object to the file as it is made, so a print of several
//! hundred megabytes is never held in memory. It writes only what exports need: dictionaries,
//! streams and the cross-reference table at the end.

use std::io::{self, Write};

pub struct PdfWriter<W: Write> {
    out: W,
    pos: u64,
    /// Each object's byte offset, by number; object 0 is the free list head.
    offsets: Vec<Option<u64>>,
}

impl<W: Write> PdfWriter<W> {
    /// A writer over `out`, starting it with the file's header.
    pub fn new(out: W) -> io::Result<Self> {
        let mut w = Self {
            out,
            pos: 0,
            offsets: vec![None],
        };
        // The second line's high bytes mark the file as binary.
        w.raw(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")?;
        Ok(w)
    }

    fn raw(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.out.write_all(bytes)?;
        self.pos += bytes.len() as u64;
        Ok(())
    }

    /// A number for an object written later, so others can refer to it first.
    pub fn reserve(&mut self) -> usize {
        self.offsets.push(None);
        self.offsets.len() - 1
    }

    fn begin(&mut self, id: usize) -> io::Result<()> {
        self.offsets[id] = Some(self.pos);
        self.raw(format!("{id} 0 obj\n").as_bytes())
    }

    /// An object that is a dictionary or any other value written as text.
    pub fn object(&mut self, id: usize, value: &str) -> io::Result<()> {
        self.begin(id)?;
        self.raw(value.as_bytes())?;
        self.raw(b"\nendobj\n")
    }

    /// A stream object; `dict` is the dictionary's entries, without `/Length` or the brackets.
    pub fn stream(&mut self, id: usize, dict: &str, data: &[u8]) -> io::Result<()> {
        self.begin(id)?;
        self.raw(format!("<< {dict} /Length {} >>\nstream\n", data.len()).as_bytes())?;
        self.raw(data)?;
        self.raw(b"\nendstream\nendobj\n")
    }

    /// Writes the cross-reference table and trailer and returns the file's size in bytes.
    pub fn finish(mut self, root: usize) -> io::Result<u64> {
        let xref = self.pos;
        let count = self.offsets.len();
        let mut table = vec![format!("xref\n0 {count}\n0000000000 65535 f ")];
        for (id, at) in self.offsets.iter().enumerate().skip(1) {
            let at = at.ok_or_else(|| io::Error::other(format!("object {id} never written")))?;
            table.push(format!("{at:010} 00000 n "));
        }
        table.push(format!(
            "trailer\n<< /Size {count} /Root {root} 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        ));
        let table = table.join("\n");
        self.raw(table.as_bytes())?;
        self.out.flush()?;
        Ok(self.pos)
    }
}

/// A number as PDF writes it: at most four decimals, no trailing zeros.
pub fn num(v: f64) -> String {
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".to_owned()
    } else {
        s.to_owned()
    }
}

/// Text as a PDF hex string, for the standard fonts' Latin encoding.
pub fn hex_text(text: &str) -> String {
    let bytes: Vec<u8> = text
        .chars()
        .map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?'))
        .collect();
    format!("<{}>", hex::encode_upper(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_short() {
        assert_eq!(num(74.409_448_8), "74.4094");
        assert_eq!(num(12.0), "12");
        assert_eq!(num(-0.000_01), "0");
        assert_eq!(hex_text("P 1/6"), "<5020312F36>");
    }

    #[test]
    fn writes_a_readable_file() {
        // Every offset in the table points at its object.
        let mut bytes = Vec::new();
        let size = {
            let mut w = PdfWriter::new(&mut bytes).unwrap();
            let (catalog, pages, page, content) =
                (w.reserve(), w.reserve(), w.reserve(), w.reserve());
            w.stream(content, "", b"0 0 m 10 10 l S").unwrap();
            w.object(page, &format!("<< /Type /Page /Parent {pages} 0 R /MediaBox [0 0 100 100] /Contents {content} 0 R >>")).unwrap();
            w.object(
                pages,
                &format!("<< /Type /Pages /Kids [{page} 0 R] /Count 1 >>"),
            )
            .unwrap();
            w.object(catalog, &format!("<< /Type /Catalog /Pages {pages} 0 R >>"))
                .unwrap();
            w.finish(catalog).unwrap()
        };
        assert_eq!(bytes.len() as u64, size);
        let text = String::from_utf8_lossy(&bytes);
        let table = &text[text.find("xref\n").unwrap()..];
        for (id, line) in table.lines().skip(3).take(4).enumerate() {
            let at: usize = line[..10].parse().unwrap();
            assert!(
                bytes[at..].starts_with(format!("{} 0 obj", id + 1).as_bytes()),
                "{line}"
            );
        }
    }
}
