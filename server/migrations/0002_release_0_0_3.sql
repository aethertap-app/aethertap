-- The list of seated users goes: who sits a game is read from its state, as the summary does.
DROP INDEX live_game_users_user;
DROP TABLE live_game_users;

-- Which card a printing is, told once for every query: for a token its own scryfall_id, for any
-- other card its oracle_id, or its scryfall_id when it has none. Worked out when read, never stored.
ALTER TABLE cards ADD COLUMN ident TEXT GENERATED ALWAYS AS (
    CASE
        WHEN json_extract(data, '$.layout') IN ('token', 'double_faced_token')
             OR json_extract(data, '$.type_line') GLOB 'Token*'
        THEN scryfall_id
        ELSE COALESCE(oracle_id, scryfall_id)
    END
) VIRTUAL;

-- A deck card's number is given out again when the newest one is deleted, so a change still
-- waiting on a phone can land on a card made after it. The table is rebuilt with AUTOINCREMENT,
-- so a number is never given out again; every column and check stays as it was.
--
-- A deck holds each card once per board, so the rebuild also joins the double lines one card left
-- on a board: the same card is the same cards.ident. The joined row keeps the smallest id and its
-- position, the copies together at most 999, and the first category there is; every other row is
-- copied unchanged.
CREATE TABLE deck_cards_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deck_id INTEGER NOT NULL REFERENCES decks (id) ON DELETE CASCADE,
    board TEXT NOT NULL CHECK (board IN ('commander', 'main', 'side', 'maybe', 'tokens')),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 999),
    scryfall_id TEXT NOT NULL REFERENCES cards (scryfall_id),
    category TEXT,
    position INTEGER NOT NULL
) STRICT;
INSERT INTO deck_cards_new (id, deck_id, board, quantity, scryfall_id, category, position)
    WITH keyed AS (
        SELECT dc.id, dc.deck_id, dc.board, dc.quantity, dc.scryfall_id, dc.category, dc.position,
               c.ident
        FROM deck_cards dc JOIN cards c ON c.scryfall_id = dc.scryfall_id
    ),
    joined AS (
        SELECT deck_id, board, ident, MIN(id) AS keep_id, SUM(quantity) AS total
        FROM keyed GROUP BY deck_id, board, ident
    )
    SELECT k.id, k.deck_id, k.board,
           CASE WHEN j.total > 999 THEN 999 ELSE j.total END,
           k.scryfall_id,
           (SELECT k2.category FROM keyed k2
             WHERE k2.deck_id = k.deck_id AND k2.board = k.board AND k2.ident = k.ident
               AND k2.category IS NOT NULL ORDER BY k2.id LIMIT 1),
           k.position
    FROM joined j JOIN keyed k ON k.id = j.keep_id;
DROP TABLE deck_cards;
ALTER TABLE deck_cards_new RENAME TO deck_cards;
CREATE INDEX deck_cards_deck ON deck_cards (deck_id, board, position);

-- A deck made before this change remembers which printing of each card was chosen; a deck made
-- after it holds each card once with Scryfall's default picture. Every deck that exists now is one
-- that remembers its printings, so it is marked for the refresh that brings its pictures up to
-- date; a deck made from now on starts at 0.
ALTER TABLE decks ADD COLUMN old_pictures INTEGER NOT NULL DEFAULT 0 CHECK (old_pictures IN (0, 1));
UPDATE decks SET old_pictures = 1;

-- A preset's last use is no longer kept in its row: what a new print starts from is the user's
-- `last_preset_id`, and nothing read `used_at`. No table points at the column, so the drop needs
-- no rebuild.
ALTER TABLE presets DROP COLUMN used_at;
