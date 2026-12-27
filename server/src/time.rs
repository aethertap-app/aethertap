use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use jiff::tz::TimeZone;

pub const DAY: i64 = 24 * 60 * 60;

/// The zone the log's times, a backup's name and a game's month follow. Read from `TZ` once at
/// the start; until then, and when nothing is set, UTC.
static ZONE: OnceLock<TimeZone> = OnceLock::new();

/// Reads `TZ` once: nothing set means UTC, and a name that is no zone is refused with its own
/// name, so the start stops on it as a wrong proxy address does.
pub fn init() -> Result<(), String> {
    let name = std::env::var("TZ").unwrap_or_default();
    let zone = zone_of(&name)?;
    let _ = ZONE.set(zone);
    Ok(())
}

/// The zone a `TZ` text names: nothing means UTC, and any other text is an IANA zone name or no
/// zone at all.
fn zone_of(name: &str) -> Result<TimeZone, String> {
    if name.is_empty() {
        return Ok(TimeZone::UTC);
    }
    TimeZone::get(name).map_err(|_| name.to_owned())
}

/// The zone the start read; UTC until it has been read, as when nothing is set.
pub fn zone() -> &'static TimeZone {
    ZONE.get_or_init(|| TimeZone::UTC)
}

/// Unix seconds.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// Unix milliseconds, for the moments whose order within a second is what the owner sees, such
/// as the order prints were added to the print queue.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_zone_text_is_a_zone_or_nothing() {
        // The zone is handed in, never set in the environment.
        assert_eq!(zone_of("").unwrap(), TimeZone::UTC);
        let rome = zone_of("Europe/Rome").unwrap();
        assert_eq!(rome.iana_name(), Some("Europe/Rome"));
        // Etc/UTC is a zone like any other, at no offset from UTC.
        let etc = zone_of("Etc/UTC").unwrap();
        let at = jiff::Timestamp::from_second(0).unwrap();
        assert_eq!(etc.to_offset(at), TimeZone::UTC.to_offset(at));
        // A name that is no zone is refused with its own name, for the start's message.
        assert_eq!(zone_of("Europe/Rmae"), Err("Europe/Rmae".to_owned()));
    }
}
