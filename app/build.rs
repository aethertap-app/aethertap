use tauri_build::{Attributes, DefaultPermissionRule, InlinedPlugin};

/// Every command of the page's contract, so their permissions exist. `read` is left out: only Rust
/// calls it, and the page must not reach it.
const COMMANDS: &[&str] = &[
    "state",
    "connect",
    "disconnect",
    "call",
    "kept",
    "wait",
    "send",
    "savePicture",
    "sendPicture",
    "sendText",
    "haptic",
    "look",
    "table",
    "clearPictures",
    "open",
    "notices",
    "noticeSettings",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_build::try_build(
        Attributes::new().plugin(
            "bridge",
            InlinedPlugin::new()
                .commands(COMMANDS)
                .default_permission(DefaultPermissionRule::AllowAllCommands),
        ),
    )
    .expect("the build is set up");
}
