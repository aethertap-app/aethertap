//! Every log line passes through one writer, which scrubs registered secrets and prints the line.

use std::io::{self, Write};
use std::sync::{OnceLock, RwLock};

use jiff::tz::TimeZone;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::fmt::time::FormatTime;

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

/// The log's clock: the moment in the zone the server started with, in the shape the default's
/// own has, with the zone's offset in place of `Z`.
struct Zoned(TimeZone);

impl Zoned {
    fn text(&self, at: jiff::Timestamp) -> String {
        at.to_zoned_datetime(self.0.clone())
            .strftime("%Y-%m-%dT%H:%M:%S%.6f%:z")
            .to_string()
    }
}

impl FormatTime for Zoned {
    fn format_time(&self, w: &mut tracing_subscriber::fmt::format::Writer<'_>) -> std::fmt::Result {
        w.write_str(&self.text(jiff::Timestamp::now()))
    }
}

/// Starts logging and routes panics through it, so a panic message is scrubbed too.
pub fn init(zone: TimeZone) {
    let filter = tracing_subscriber::EnvFilter::new("info,sqlx=warn,tower_http=warn");
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_target(false)
        .with_writer(Scrubbed)
        .with_timer(Zoned(zone))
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

    #[test]
    fn the_log_time_is_the_zone_s_own() {
        // The moments are handed in, never set in the environment.
        let moment = |y: i16, m: i8, d: i8, h: i8, mi: i8| {
            jiff::civil::datetime(y, m, d, h, mi, 0, 123_456_000)
                .to_zoned_datetime(TimeZone::UTC)
                .unwrap()
                .timestamp()
        };
        let rome = Zoned(TimeZone::get("Europe/Rome").unwrap());
        // Summer and winter in Rome, and the hour that comes twice in autumn.
        assert_eq!(
            rome.text(moment(2026, 7, 1, 12, 0)),
            "2026-07-01T14:00:00.123456+02:00"
        );
        assert_eq!(
            rome.text(moment(2026, 1, 15, 12, 0)),
            "2026-01-15T13:00:00.123456+01:00"
        );
        assert_eq!(
            rome.text(moment(2026, 10, 25, 0, 30)),
            "2026-10-25T02:30:00.123456+02:00"
        );
        assert_eq!(
            rome.text(moment(2026, 10, 25, 1, 30)),
            "2026-10-25T02:30:00.123456+01:00"
        );
        // UTC keeps the default's shape, with its offset spelled out.
        assert_eq!(
            Zoned(TimeZone::UTC).text(moment(2026, 7, 1, 12, 0)),
            "2026-07-01T12:00:00.123456+00:00"
        );
    }
}
