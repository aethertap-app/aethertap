//! The notice of a newer Aethertap: the newest release on GitHub beside this server's own version,
//! so the admin sees when an update is out and what it changed. Only the admin is answered, and a
//! user who is no admin is refused as every admin route refuses them. GitHub is asked at most once
//! a second and its answer kept a day; nothing about the server or its users goes with the ask.
//! GitHub cannot be reached, has no release, or has nothing newer: the answer is `null`, never an
//! error on screen.

use std::time::Duration;

use axum::Json;
use axum::extract::State;
use serde::Serialize;
use serde_json::Value;

use crate::AppState;
use crate::auth::Session;
use crate::error::AppResult;
use crate::identity::VERSION;
use crate::outside::{Freshness, Request, Source};

const RELEASES: &str = "https://api.github.com/repos/aethertap-app/aethertap/releases/latest";
/// The newest release answers at most once a day.
const ONE_DAY: Duration = Duration::from_hours(24);
/// The longest one note line is kept, in characters.
const NOTE_MAX: usize = 200;
/// The most note lines one release gives.
const NOTES: usize = 8;

/// A newer Aethertap, as the notice shows it.
#[derive(Serialize, utoipa::ToSchema)]
pub struct NewerRelease {
    /// The release's version, its tag without the leading `v`.
    version: String,
    /// What changed, a line each.
    notes: Vec<String>,
}

/// The newest release beside this server's own version, for the admin's notice. `null` when GitHub
/// cannot be reached or has no release, when its newest is a draft or a prerelease, is not newer
/// than this server, or is not a plain three-number version.
#[utoipa::path(
    get,
    path = "/api/update",
    responses((status = OK, body = Option<NewerRelease>))
)]
pub async fn latest(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
) -> AppResult<Json<Option<NewerRelease>>> {
    session.require_admin()?;
    let answer = match state
        .outside
        .json(
            Request::get(Source::GitHub, RELEASES, ONE_DAY),
            Freshness::Page,
        )
        .await
    {
        Ok(answer) => answer,
        // Never an error on screen: the notice is simply not there.
        Err(e) => {
            tracing::debug!("the newest release could not be read: {e}");
            return Ok(Json(None));
        }
    };
    Ok(Json(newer(&answer)))
}

/// The answer as the notice shows it, or `null` when there is nothing newer to tell.
fn newer(answer: &Value) -> Option<NewerRelease> {
    if answer
        .get("draft")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || answer
            .get("prerelease")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        return None;
    }
    let tag = answer.get("tag_name").and_then(Value::as_str)?;
    let release = version_parts(tag)?;
    if release <= version_parts(VERSION).unwrap_or([0, 0, 0]) {
        return None;
    }
    Some(NewerRelease {
        version: tag.strip_prefix('v').unwrap_or(tag).to_owned(),
        notes: notes_of(answer.get("body").and_then(Value::as_str).unwrap_or("")),
    })
}

/// A tag as three numbers with dots, the leading `v` set aside; nothing for any other shape, such
/// as `1.2`, `1.2.3.4` or `release`.
fn version_parts(tag: &str) -> Option<[u64; 3]> {
    let text = tag.strip_prefix('v').unwrap_or(tag);
    let mut parts = text.split('.');
    let major: u64 = parts.next()?.parse().ok()?;
    let minor: u64 = parts.next()?.parse().ok()?;
    let patch: u64 = parts.next()?.parse().ok()?;
    // A fourth part makes it no plain version.
    if parts.next().is_some() {
        return None;
    }
    Some([major, minor, patch])
}

/// The notes as the notice shows them: the lines of the body that start with `- ` or `* `, without
/// the mark, without `**` and backticks, trimmed, empty ones left out, each cut at 200 characters,
/// 8 at most. No body gives nothing.
fn notes_of(body: &str) -> Vec<String> {
    body.lines()
        .filter_map(|line| {
            let rest = line
                .strip_prefix("- ")
                .or_else(|| line.strip_prefix("* "))?;
            let note = rest.replace("**", "").replace('`', "");
            let note = note.trim();
            if note.is_empty() {
                return None;
            }
            Some(note.chars().take(NOTE_MAX).collect())
        })
        .take(NOTES)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_is_three_numbers_with_dots_or_nothing() {
        assert_eq!(version_parts("v0.0.4"), Some([0, 0, 4]));
        assert_eq!(version_parts("0.0.4"), Some([0, 0, 4]));
        assert_eq!(version_parts("0.0.10"), Some([0, 0, 10]));
        for bad in [
            "",
            "v",
            "1.2",
            "1.2.3.4",
            "release",
            "vv0.0.4",
            "0.0.x",
            "v0.0.4-beta",
        ] {
            assert_eq!(version_parts(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_version_is_newer_as_its_numbers() {
        // 0.0.10 is newer than 0.0.9, compared as numbers, not as words.
        assert!(version_parts("v0.0.10").unwrap() > version_parts("0.0.9").unwrap());
        assert!(version_parts("v1.0.0").unwrap() > version_parts("v0.99.99").unwrap());
        assert!(version_parts("v0.0.9").unwrap() <= version_parts("0.0.10").unwrap());
        assert!(version_parts("v0.0.9").unwrap() <= version_parts("0.0.9").unwrap());
    }

    #[test]
    fn the_notes_are_the_marked_lines_clean_and_in_order() {
        let body = "Intro.\n- **Bold** and `code`\n* A star line\n- \n-9. no mark\nplain line\n";
        assert_eq!(notes_of(body), ["Bold and code", "A star line"]);
        assert_eq!(notes_of(""), Vec::<String>::new());
    }

    #[test]
    fn a_note_is_cut_at_two_hundred_characters_and_eight_at_most() {
        let long = format!("- {}", "x".repeat(300));
        let body = (0..12)
            .map(|_| long.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let notes = notes_of(&body);
        assert_eq!(notes.len(), 8);
        assert!(notes.iter().all(|n| n.chars().count() == NOTE_MAX));
    }
}
