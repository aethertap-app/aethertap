use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::logs::redact;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    BadRequest(String),
    #[error("Not signed in")]
    Unauthorized,
    /// A refused sign in, saying what was wrong with it; a 401 like `Unauthorized`.
    #[error("{0}")]
    SignInRefused(&'static str),
    /// A print changed on another device while a page held an older copy of it; a 409 like
    /// `Conflict`, with the words of its own.
    #[error("This print changed on another device. Reload it.")]
    PrintChanged,
    #[error("{0}")]
    Forbidden(&'static str),
    #[error("Not found")]
    NotFound,
    #[error("This game was closed")]
    Gone,
    #[error("This game went on on another device")]
    Conflict,
    #[error("Too many attempts")]
    TooMany { retry_after_secs: u64 },
    #[error("{service} paused, asks again in {retry_after_secs} s")]
    Paused {
        service: &'static str,
        retry_after_secs: u64,
    },
    #[error("{service} failed: {detail}")]
    Outside {
        service: &'static str,
        status: u16,
        detail: String,
    },
    /// The host answered, but with no picture in it: a clear no, told apart from a failed ask.
    #[error("No picture at the address")]
    NoPicture,
    #[error("Server error")]
    Internal(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn bad(message: impl Into<String>) -> Self {
        Self::BadRequest(message.into())
    }
}

/// A name as it is kept: trimmed, 1 to `max` characters.
pub(crate) fn checked_name(name: &str, max: usize) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > max {
        return Err(AppError::bad(format!("Name must be 1 to {max} characters")));
    }
    Ok(name.to_owned())
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

/// A print's own errors, with their words kept as they are: a refusal is shown as a bad request,
/// an error inside the app as an internal one.
impl From<aethertap_print::error::Error> for AppError {
    fn from(e: aethertap_print::error::Error) -> Self {
        match e {
            aethertap_print::error::Error::Bad(message) => AppError::bad(message),
            aethertap_print::error::Error::Internal(detail) => AppError::Internal(detail),
        }
    }
}

impl From<sqlx::migrate::MigrateError> for AppError {
    fn from(e: sqlx::migrate::MigrateError) -> Self {
        Self::Internal(e.to_string())
    }
}

#[derive(serde::Serialize)]
struct Body {
    error: String,
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = match &self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized | Self::SignInRefused(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::Gone => StatusCode::GONE,
            Self::Conflict | Self::PrintChanged => StatusCode::CONFLICT,
            Self::TooMany { .. } | Self::Paused { .. } => StatusCode::TOO_MANY_REQUESTS,
            Self::Outside { .. } | Self::NoPicture => StatusCode::BAD_GATEWAY,
            Self::Internal(detail) => {
                tracing::error!("{detail}");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        let mut response = (
            status,
            Json(Body {
                error: redact(&self.to_string()),
            }),
        )
            .into_response();
        if let Self::TooMany { retry_after_secs }
        | Self::Paused {
            retry_after_secs, ..
        } = self
            && let Ok(v) = HeaderValue::from_str(&retry_after_secs.to_string())
        {
            response.headers_mut().insert(header::RETRY_AFTER, v);
        }
        response
    }
}
