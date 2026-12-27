#![forbid(unsafe_code)]

pub mod auth;
pub mod backups;
pub mod combos;
pub mod db;
pub mod decklist;
pub mod decks;
pub mod devices;
pub mod error;
pub mod export;
pub mod games;
pub mod http;
pub mod identity;
pub mod images;
pub mod logs;
pub mod mpc;
pub mod news;
pub mod outside;
pub mod passkeys;
pub mod players;
pub mod precons;
pub mod presets;
pub mod prints;
pub mod proxy;
pub mod received;
pub mod scryfall;
pub mod serve;
pub mod settings;
pub mod share;
pub mod spoilers;
pub mod story;
pub mod time;
pub mod totp;
pub mod update;
pub mod users;
mod web;

use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::error::AppResult;

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub auth: auth::Auth,
    pub outside: outside::Outside,
    /// The news feeds' client and address rule; when a feed is due, Home reads it behind the
    /// answer, each feed by one reader only.
    pub news: news::News,
    /// The data folder: the database, and the image cache under `img/`.
    pub data: PathBuf,
    /// One backup or restore at a time.
    pub backup_lock: std::sync::Arc<tokio::sync::Mutex<()>>,
    /// The decks a refresh is running for, so a second request for one answers at once.
    pub refreshing: decks::Refreshing,
    /// WebAuthn ceremonies that started but have not finished, in memory by a random id.
    pub ceremonies: passkeys::Ceremonies,
    /// The reverse proxies that may connect; with none, anyone may.
    pub proxies: Vec<std::net::IpAddr>,
}

/// Opens the data folder and readies everything a fresh or existing install needs.
pub async fn start(data: &Path) -> AppResult<AppState> {
    let db = db::open(data).await?;
    let auth = auth::Auth::default();
    presets::seed(&db).await?;
    auth::ensure_account(&db, &auth).await?;
    let outside = outside::Outside::new(db.clone())?;
    let news = news::News::start()?;
    Ok(AppState {
        db,
        auth,
        outside,
        news,
        data: data.to_path_buf(),
        backup_lock: std::sync::Arc::new(tokio::sync::Mutex::new(())),
        refreshing: decks::Refreshing::default(),
        ceremonies: passkeys::Ceremonies::default(),
        proxies: Vec::new(),
    })
}
