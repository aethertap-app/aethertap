//! Every setting, declared once: its key, its default and what it accepts. A row is stored only
//! once a setting differs from its default.

use std::collections::BTreeMap;

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;

use crate::AppState;
use crate::auth::Session;
use crate::error::{AppError, AppResult};

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Setting {
    /// Set once setup has been finished or put off.
    SetupDone,
    /// Importing cards also adds the tokens they make.
    AutoTokens,
    /// Every user must have two factor: one without it sets it up at their next sign in.
    RequireTotp,
}

impl Setting {
    pub const ALL: [Self; 3] = [Self::SetupDone, Self::AutoTokens, Self::RequireTotp];

    pub const fn key(self) -> &'static str {
        match self {
            Self::SetupDone => "setup_done",
            Self::AutoTokens => "auto_tokens",
            Self::RequireTotp => "require_totp",
        }
    }

    fn default_value(self) -> Value {
        match self {
            Self::SetupDone | Self::RequireTotp => Value::Bool(false),
            Self::AutoTokens => Value::Bool(true),
        }
    }

    fn accepts(self, value: &Value) -> bool {
        match self {
            Self::SetupDone | Self::AutoTokens | Self::RequireTotp => value.is_boolean(),
        }
    }

    fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.key() == key)
    }
}

pub type Values = BTreeMap<&'static str, Value>;

pub async fn load(db: &SqlitePool) -> AppResult<Values> {
    let rows = sqlx::query!("SELECT key, value FROM settings")
        .fetch_all(db)
        .await?;
    let mut values: Values = Setting::ALL
        .iter()
        .map(|s| (s.key(), s.default_value()))
        .collect();
    for row in rows {
        let Some(setting) = Setting::from_key(&row.key) else {
            continue;
        };
        // A stored value that no longer parses falls back to the default rather than failing.
        if let Ok(v) = serde_json::from_str::<Value>(&row.value)
            && setting.accepts(&v)
        {
            values.insert(setting.key(), v);
        }
    }
    Ok(values)
}

pub async fn store(db: &SqlitePool, setting: Setting, value: &Value) -> AppResult<()> {
    if !setting.accepts(value) {
        return Err(AppError::bad(format!(
            "Invalid value for {}",
            setting.key()
        )));
    }
    let key = setting.key();
    if *value == setting.default_value() {
        sqlx::query!("DELETE FROM settings WHERE key = ?", key)
            .execute(db)
            .await?;
    } else {
        let text = value.to_string();
        sqlx::query!(
            "INSERT INTO settings (key, value) VALUES (?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            key,
            text
        )
        .execute(db)
        .await?;
    }
    Ok(())
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct SettingsView {
    #[schema(value_type = Object)]
    values: Values,
}

#[utoipa::path(get, path = "/api/settings", responses((status = OK, body = SettingsView)))]
pub async fn get_settings(State(state): State<AppState>) -> AppResult<Json<SettingsView>> {
    let values = load(&state.db).await?;
    Ok(Json(SettingsView { values }))
}

/// Saves the settings sent; the others keep their value. The admin's work: settings are shared
/// by every user.
#[utoipa::path(put, path = "/api/settings", responses((status = OK, body = SettingsView)))]
pub async fn put_settings(
    State(state): State<AppState>,
    axum::Extension(session): axum::Extension<Session>,
    Json(changes): Json<BTreeMap<String, Value>>,
) -> AppResult<Json<SettingsView>> {
    session.require_admin()?;
    let mut parsed = Vec::with_capacity(changes.len());
    for (key, value) in &changes {
        let setting = Setting::from_key(key)
            .ok_or_else(|| AppError::bad(format!("Unknown setting {key}")))?;
        if !setting.accepts(value) {
            return Err(AppError::bad(format!("Invalid value for {key}")));
        }
        parsed.push((setting, value));
    }
    for (setting, value) in parsed {
        store(&state.db, setting, value).await?;
    }
    let values = load(&state.db).await?;
    Ok(Json(SettingsView { values }))
}
