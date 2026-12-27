//! The schema's moves between the migration files, on databases of their own.

use std::path::Path;
use std::str::FromStr;

use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tempfile::TempDir;

/// A pool on a fresh database file in `dir`, with foreign keys on as the server keeps them.
async fn pool_in(dir: &TempDir) -> SqlitePool {
    let file = dir.path().join("test.db");
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{}", file.display()))
        .unwrap()
        .create_if_missing(true)
        .foreign_keys(true);
    SqlitePoolOptions::new()
        .connect_with(options)
        .await
        .unwrap()
}

/// The migration files up to `up_to`, run in order on `pool`.
async fn apply(pool: &SqlitePool, up_to: i64) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let all = sqlx::migrate::Migrator::new(dir).await.unwrap();
    let chosen = sqlx::migrate::Migrator::with_migrations(
        all.migrations
            .iter()
            .filter(|m| m.version <= up_to)
            .cloned()
            .collect(),
    );
    chosen.run(pool).await.unwrap();
}

/// Two cards, two decks and four cards between them, as the first migration allows them.
async fn fill(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO cards (scryfall_id, name, data, fetched_at)
         VALUES ('c1', 'Card One', '{}', 1), ('c2', 'Card Two', '{}', 1)",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO decks (id, name, created_at, updated_at, user_id)
         VALUES (1, 'Deck A', 1, 1, 1), (2, 'Deck B', 1, 1, 1)",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
         VALUES (1, 'commander', 1, 'c1', 0), (1, 'main', 4, 'c2', 1),
                (2, 'main', 2, 'c1', 0), (2, 'side', 1, 'c2', 5)",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_database_of_the_first_migration_keeps_every_card_through_the_second() {
    let dir = TempDir::new().unwrap();
    let pool = pool_in(&dir).await;
    apply(&pool, 1).await;
    fill(&pool).await;
    apply(&pool, 2).await;
    // Every card is still there, under its number and its deck.
    let rows: Vec<(i64, i64)> = sqlx::query_as("SELECT id, deck_id FROM deck_cards ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(rows, vec![(1, 1), (2, 1), (3, 2), (4, 2)]);
    // And the rebuild left the table with its checks and its index.
    let index: Option<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'deck_cards' AND name = 'deck_cards_deck'")
            .fetch_optional(&pool)
            .await
            .unwrap();
    assert_eq!(index.as_deref(), Some("deck_cards_deck"));
}

#[tokio::test]
async fn a_deleted_newest_card_number_is_not_given_out_again() {
    let dir = TempDir::new().unwrap();
    let pool = pool_in(&dir).await;
    apply(&pool, 1).await;
    fill(&pool).await;
    apply(&pool, 2).await;
    // The newest number goes, and the card made after it takes a number of its own.
    sqlx::query("DELETE FROM deck_cards WHERE id = 4")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
         VALUES (1, 'main', 1, 'c1', 9)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let id: i64 = sqlx::query_scalar("SELECT id FROM deck_cards WHERE position = 9")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(id, 5, "the deleted number was given out again");
    // And it never comes back, however many come and go.
    sqlx::query("DELETE FROM deck_cards WHERE id = 5")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO deck_cards (deck_id, board, quantity, scryfall_id, position)
         VALUES (1, 'main', 1, 'c1', 10)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let id: i64 = sqlx::query_scalar("SELECT id FROM deck_cards WHERE position = 10")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(id, 6);
}

#[tokio::test]
async fn the_second_migration_joins_the_double_lines_of_one_card_and_marks_the_decks() {
    let dir = TempDir::new().unwrap();
    let pool = pool_in(&dir).await;
    apply(&pool, 1).await;
    // One card in two printings on the main board, the same card on the commander board, and two
    // pictures of one token on the tokens board.
    sqlx::query(
        "INSERT INTO cards (scryfall_id, oracle_id, name, data, fetched_at) VALUES
          ('sol-a', 'oracle-sol', 'Sol Ring', '{\"layout\":\"normal\",\"type_line\":\"Artifact\"}', 1),
          ('sol-b', 'oracle-sol', 'Sol Ring', '{\"layout\":\"normal\",\"type_line\":\"Artifact\"}', 1),
          ('treasure-a', 'oracle-treasure', 'Treasure', '{\"layout\":\"token\",\"type_line\":\"Token Artifact\"}', 1),
          ('treasure-b', 'oracle-treasure', 'Treasure', '{\"layout\":\"double_faced_token\",\"type_line\":\"Token Artifact\"}', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO decks (id, name, created_at, updated_at, user_id) VALUES (1, 'Deck', 1, 1, 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO deck_cards (id, deck_id, board, quantity, scryfall_id, category, position) VALUES
          (1, 1, 'main', 2, 'sol-a', NULL, 0),
          (2, 1, 'main', 3, 'sol-b', 'Removal', 1),
          (3, 1, 'commander', 1, 'sol-a', NULL, 0),
          (4, 1, 'tokens', 1, 'treasure-a', NULL, 0),
          (5, 1, 'tokens', 2, 'treasure-b', NULL, 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    apply(&pool, 2).await;
    // The two printings of one card on the main board are one row: the smallest id and its
    // position, the copies together at most 999, the first category there is. The same card on
    // the commander board stays, and the two pictures of the token stay, for a token is its own
    // printing.
    let rows: Vec<(i64, String, i64, String, Option<String>, i64)> = sqlx::query_as(
        "SELECT id, board, quantity, scryfall_id, category, position FROM deck_cards ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![
            (
                1,
                "main".to_owned(),
                5,
                "sol-a".to_owned(),
                Some("Removal".to_owned()),
                0
            ),
            (3, "commander".to_owned(), 1, "sol-a".to_owned(), None, 0),
            (4, "tokens".to_owned(), 1, "treasure-a".to_owned(), None, 0),
            (5, "tokens".to_owned(), 2, "treasure-b".to_owned(), None, 1),
        ]
    );
    // Every deck that exists is marked as remembering its printings.
    let old_pictures: i64 = sqlx::query_scalar("SELECT old_pictures FROM decks WHERE id = 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(old_pictures, 1);
}
