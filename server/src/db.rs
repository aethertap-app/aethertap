use std::fs::{self, OpenOptions};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::error::{AppError, AppResult};

pub const FILE_NAME: &str = "aethertap.db";

/// Opens the database in the data folder, readable by its owner only, and brings its schema up
/// to date.
pub async fn open(data: &Path) -> AppResult<SqlitePool> {
    fs::create_dir_all(data)
        .map_err(|e| AppError::Internal(format!("data folder {}: {e}", data.display())))?;
    fs::set_permissions(data, fs::Permissions::from_mode(0o700))
        .map_err(|e| AppError::Internal(format!("data folder {}: {e}", data.display())))?;
    let file = data.join(FILE_NAME);
    // SQLite gives its journal files the database file's permissions, so the file is made first.
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(&file)
        .map_err(|e| AppError::Internal(format!("database {}: {e}", file.display())))?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600))
        .map_err(|e| AppError::Internal(format!("database {}: {e}", file.display())))?;
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", file.display()))?
        .journal_mode(SqliteJournalMode::Wal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

/// Starts a transaction that will write, taking SQLite's write lock at once. A plain one that reads
/// first and writes later fails straight away when another write lands in between, and the busy
/// timeout does not help it; this one waits its turn.
pub(crate) async fn begin(db: &SqlitePool) -> AppResult<Transaction<'static, Sqlite>> {
    Ok(db.begin_with("BEGIN IMMEDIATE").await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_transaction_that_reads_first_waits_for_another_write() {
        let dir = tempfile::tempdir().unwrap();
        let pool = open(dir.path()).await.unwrap();
        let mut tx = begin(&pool).await.unwrap();
        let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM decks")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        // The other write starts while this transaction has only read.
        let other = tokio::spawn({
            let pool = pool.clone();
            async move {
                sqlx::query("UPDATE presets SET updated_at = 5")
                    .execute(&pool)
                    .await
            }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        sqlx::query("UPDATE presets SET updated_at = 4")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(other.await.unwrap().is_ok());
    }
}
