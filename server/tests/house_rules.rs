//! Rules that hold across the whole repository.

use std::fs;
use std::path::{Path, PathBuf};

/// Folders that hold what tools make or fetch, never what is written by hand.
const SKIPPED: &[&str] = &[
    ".git",
    "target",
    "node_modules",
    "dist",
    "build",
    ".gradle",
    ".kotlin",
    ".dev",
    "data",
    "generated",
];

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        let name = entry.file_name();
        if path.is_dir() {
            if !SKIPPED.iter().any(|s| name == *s) {
                files(&path, out);
            }
        } else {
            out.push(path);
        }
    }
}

/// Every icon the page head and the web manifest name, from the brand kit, is served, and so is
/// the mark the interface draws.
#[test]
fn the_logo_is_whole() {
    let public = repository().join("web/public");
    let head = fs::read_to_string(repository().join("web/index.html")).unwrap();
    let manifest = fs::read_to_string(public.join("site.webmanifest")).unwrap();
    let named: Vec<&str> = [head.as_str(), manifest.as_str()]
        .into_iter()
        .flat_map(|t| t.split('"'))
        .filter(|s| s.starts_with('/') && !s.starts_with("/src/") && s.contains('.'))
        .chain(["/svg/aethertap-mark-dark.svg", "/png/icon-256.png"])
        .collect();
    assert!(named.len() > 6, "found too few icons: {named:?}");
    for path in named {
        let file = public.join(path.trim_start_matches('/'));
        assert!(file.is_file(), "missing {}", file.display());
    }
}

#[test]
fn no_em_or_en_dash_anywhere() {
    let mut all = Vec::new();
    files(&repository(), &mut all);
    let mut found = Vec::new();
    for path in &all {
        let Ok(text) = fs::read_to_string(path) else {
            continue;
        };
        for (n, line) in text.lines().enumerate() {
            if line.contains(['\u{2013}', '\u{2014}']) {
                found.push(format!("{}:{}", path.display(), n + 1));
            }
        }
    }
    assert!(all.len() > 20, "the repository walk found too little");
    assert!(found.is_empty(), "em or en dash in:\n{}", found.join("\n"));
}
