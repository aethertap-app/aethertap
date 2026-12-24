//! The one place Aethertap's name is declared.

pub const NAME: &str = "Aethertap";
pub const SLUG: &str = "aethertap";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Writes carry this header; a cross-site form cannot set it.
pub const CSRF_HEADER: &str = "x-aethertap";
pub const SESSION_COOKIE: &str = "aethertap_session";

pub fn user_agent() -> String {
    format!("{NAME}/{VERSION}")
}

#[cfg(test)]
mod tests {
    /// The version between the quotes that follow a manifest's version key.
    fn version_named<'a>(text: &'a str, key: &str) -> &'a str {
        let (_, rest) = text.split_once(key).expect("the manifest names no version");
        let (version, _) = rest.split_once('"').expect("the version is not quoted");
        version
    }

    /// The version on a Cargo manifest's own `version = ` line, not a dependency's.
    fn cargo_version(manifest: &str) -> &str {
        let line = manifest
            .lines()
            .find(|line| line.starts_with("version = \""))
            .expect("the manifest has no version line");
        version_named(line, "version = \"")
    }

    #[test]
    fn the_four_files_name_the_same_version() {
        // Only server/ is in the Docker build context, so its manifest is read at compile
        // time; the other three are read here, where the whole repository exists.
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let read = |path: &str| std::fs::read_to_string(format!("{root}/{path}")).expect(path);
        let app_manifest = read("app/Cargo.toml");
        let tauri_config = read("app/tauri.conf.json");
        let web_manifest = read("web/package.json");

        let versions = [
            cargo_version(include_str!("../Cargo.toml")),
            cargo_version(&app_manifest),
            version_named(&tauri_config, "\"version\": \""),
            version_named(&web_manifest, "\"version\": \""),
        ];
        assert!(
            versions.windows(2).all(|pair| pair[0] == pair[1]),
            "the manifests disagree: {versions:?}"
        );
    }
}
