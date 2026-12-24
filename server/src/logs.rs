//! Every log line passes through one writer, which scrubs registered secrets and prints the line.

use std::io::{self, Write};
use std::sync::{OnceLock, RwLock};

use tracing_subscriber::fmt::MakeWriter;

const MASK: &str = "[redacted]";

fn registry() -> &'static RwLock<Vec<String>> {
    static SECRETS: OnceLock<RwLock<Vec<String>>> = OnceLock::new();
    SECRETS.get_or_init(|| RwLock::new(Vec::new()))
}

/// Registers a secret the moment it is read, so no log line or error text can carry it.
pub fn register_secret(secret: &str) {
    if secret.is_empty() {
        return;
    }
    let mut secrets = registry()
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !secrets.iter().any(|s| s == secret) {
        secrets.push(secret.to_owned());
        // Longest first, so a secret containing another is masked whole.
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }
}

pub fn redact(text: &str) -> String {
    let secrets = registry()
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut out = text.to_owned();
    for secret in secrets.iter() {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), MASK);
        }
    }
    out
}

/// Where log lines go: standard output, scrubbed.
#[derive(Clone, Copy, Default)]
struct Scrubbed;

impl<'a> MakeWriter<'a> for Scrubbed {
    type Writer = LineWriter;

    fn make_writer(&'a self) -> Self::Writer {
        LineWriter { bytes: Vec::new() }
    }
}

/// Collects one formatted event and prints it, scrubbed, when dropped.
struct LineWriter {
    bytes: Vec<u8>,
}

impl LineWriter {
    fn scrubbed(&self) -> String {
        redact(&String::from_utf8_lossy(&self.bytes))
    }
}

impl Write for LineWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for LineWriter {
    fn drop(&mut self) {
        if self.bytes.is_empty() {
            return;
        }
        let text = self.scrubbed();
        let mut out = io::stdout().lock();
        // A closed stdout must not take the app down.
        let _ = out.write_all(text.as_bytes());
        let _ = out.flush();
    }
}

/// Starts logging and routes panics through it, so a panic message is scrubbed too.
pub fn init() {
    let filter = tracing_subscriber::EnvFilter::new("info,sqlx=warn,tower_http=warn");
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_target(false)
        .with_writer(Scrubbed)
        .init();
    std::panic::set_hook(Box::new(|info| {
        tracing::error!("panic: {info}");
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registered_secret_is_scrubbed() {
        register_secret("s3cret-token-xyz");
        assert_eq!(
            redact("key=s3cret-token-xyz end"),
            format!("key={MASK} end")
        );
    }

    #[test]
    fn a_written_line_is_scrubbed() {
        register_secret("another-secret-42");
        let mut w = Scrubbed.make_writer();
        w.write_all(b"failed with another-secret-42\n").unwrap();
        assert_eq!(w.scrubbed(), format!("failed with {MASK}\n"));
        // Dropping prints it; the scrubbed text is what reaches the output.
        w.bytes.clear();
    }
}
