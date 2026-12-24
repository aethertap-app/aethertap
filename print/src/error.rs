//! The errors a print makes, each carrying its words as they are shown.

/// A refusal the user can act on, and an error inside the app. Callers turn them into their own
/// errors with the words kept as they are.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A refusal, shown to the user as it is written.
    #[error("{0}")]
    Bad(String),
    /// An error inside the app, its detail kept as it is.
    #[error("{0}")]
    Internal(String),
}
