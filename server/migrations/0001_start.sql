CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

CREATE TABLE outside_cache (
    source TEXT NOT NULL,
    key TEXT NOT NULL,
    body TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (source, key)
) STRICT;

CREATE TABLE source_pauses (
    source TEXT PRIMARY KEY,
    -- Until when the source is paused, in seconds.
    until INTEGER NOT NULL
) STRICT;

CREATE TABLE cards (
    scryfall_id TEXT PRIMARY KEY,
    oracle_id TEXT,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
) STRICT;

CREATE TABLE decks (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    format TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    user_id INTEGER NOT NULL DEFAULT 1,
    -- Nothing means the deck's owner, so the name follows a rename of the owner.
    author TEXT,
    -- The one art the owner chose for the deck: a card picture address.
    cover TEXT,
    -- The key a deck made offline is sent under; the same key again answers the deck already made.
    made_key INTEGER
) STRICT;

CREATE TABLE deck_cards (
    id INTEGER PRIMARY KEY,
    deck_id INTEGER NOT NULL REFERENCES decks (id) ON DELETE CASCADE,
    board TEXT NOT NULL CHECK (board IN ('commander', 'main', 'side', 'maybe', 'tokens')),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 999),
    scryfall_id TEXT NOT NULL REFERENCES cards (scryfall_id),
    category TEXT,
    position INTEGER NOT NULL
) STRICT;

CREATE TABLE deck_misses (
    id INTEGER PRIMARY KEY,
    deck_id INTEGER NOT NULL REFERENCES decks (id) ON DELETE CASCADE,
    line TEXT NOT NULL,
    reason TEXT NOT NULL
) STRICT;

CREATE TABLE prints (
    id INTEGER PRIMARY KEY,
    deck_id INTEGER REFERENCES decks (id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    sheet TEXT NOT NULL,
    slots TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    preset_id INTEGER REFERENCES presets (id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL DEFAULT 1,
    -- When the print was added to the queue, in ms; nothing when it is not queued.
    queued_at INTEGER,
    received TEXT CHECK (received IN ('waiting', 'accepted')),
    -- The user who sent the copy, nothing for a print of one's own.
    sent_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    -- The print this copy was sent from.
    sent_from INTEGER REFERENCES prints (id) ON DELETE SET NULL,
    -- When the print was last exported.
    exported_at INTEGER
);

CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    -- 1 while the password is the one-time password printed to the log.
    must_change INTEGER NOT NULL CHECK (must_change IN (0, 1)),
    created_at INTEGER NOT NULL,
    -- The two factor secret; nothing while it is off.
    totp_secret TEXT,
    -- A secret waiting for one code from it to prove the app holds it.
    totp_pending TEXT,
    -- The last 30 s step spent, so a code counts once.
    totp_last_step INTEGER,
    -- The UUID passkeys bind to.
    webauthn_id TEXT,
    -- One role per user; no foreign key, so a deleted role moves its users to User in code.
    role_id INTEGER NOT NULL DEFAULT 2,
    -- Whether the first account's name question is answered.
    name_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (name_confirmed IN (0, 1)),
    -- The preset the next print starts from.
    last_preset_id INTEGER REFERENCES presets (id) ON DELETE SET NULL,
    -- Nothing until the account has opened Home once; its first look marks every spoiler New.
    spoilers_seen_at TEXT,
    look TEXT NOT NULL DEFAULT 'device' CHECK (look IN ('dark', 'light', 'device'))
) STRICT;

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    refreshed_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    -- 1 while two factor is required and the session can only set it up.
    totp_due INTEGER NOT NULL DEFAULT 0 CHECK (totp_due IN (0, 1))
) STRICT;

CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rp_id TEXT NOT NULL,
    credential TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
) STRICT;

CREATE TABLE roles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE
) STRICT;

CREATE TABLE games (
    id INTEGER PRIMARY KEY,
    -- The device's own game id; a game sent under it again is the same game.
    device_id TEXT NOT NULL UNIQUE,
    host INTEGER REFERENCES users (id) ON DELETE SET NULL,
    format TEXT NOT NULL,
    starting_life INTEGER NOT NULL,
    -- A key of the seat layouts the app offers.
    layout TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    turns INTEGER NOT NULL,
    -- The winning seat's number, or nothing for a draw.
    winner INTEGER,
    created_at INTEGER NOT NULL,
    -- The seat number the game began from.
    first_seat INTEGER
) STRICT;

CREATE TABLE game_seats (
    game INTEGER NOT NULL REFERENCES games (id) ON DELETE CASCADE,
    -- The seat's number at the table, in seat order from 0.
    seat INTEGER NOT NULL,
    user INTEGER REFERENCES users (id) ON DELETE SET NULL,
    -- The name as it was at the table, kept when the user is gone.
    name TEXT NOT NULL,
    deck INTEGER REFERENCES decks (id) ON DELETE SET NULL,
    -- The deck's name as it was, kept when the deck is gone.
    deck_name TEXT,
    -- The commanders' names as they were, a JSON list in board order.
    commanders TEXT NOT NULL,
    life INTEGER NOT NULL,
    poison INTEGER NOT NULL,
    out INTEGER NOT NULL CHECK (out IN (0, 1)),
    -- How the seat went out; nothing for a seat not out.
    out_by TEXT,
    -- The counters in use, a JSON list of { kind, name, value }.
    counters TEXT NOT NULL DEFAULT '[]',
    -- The time the seat spent on its turns, in ms.
    time_ms INTEGER NOT NULL DEFAULT 0,
    -- 1 when the seat had neither a user nor a saved player.
    unclaimed INTEGER NOT NULL DEFAULT 0,
    answer TEXT NOT NULL DEFAULT 'accepted' CHECK (answer IN ('waiting', 'accepted', 'discarded'))
) STRICT;

CREATE TABLE live_games (
    id INTEGER PRIMARY KEY,
    -- The device's own game id; unique, so a game sent under it again is the same live game.
    device_id TEXT NOT NULL UNIQUE,
    host INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- The game's state as the device sent it: JSON text, kept as sent.
    state TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE live_game_users (
    live_game INTEGER NOT NULL REFERENCES live_games (id) ON DELETE CASCADE,
    user INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (live_game, user)
) STRICT;

CREATE TABLE closed_live_games (
    -- The device's own game id, as live_games carries it.
    device_id TEXT PRIMARY KEY,
    closed_at INTEGER NOT NULL
) STRICT;

CREATE TABLE devices (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE REFERENCES sessions (token_hash) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE deck_tags (
    deck_id INTEGER NOT NULL REFERENCES decks (id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (deck_id, tag)
) STRICT;

CREATE TABLE print_marks (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    print_id INTEGER REFERENCES prints (id) ON DELETE SET NULL,
    marked_at INTEGER NOT NULL
) STRICT;

CREATE TABLE print_mark_cards (
    mark_id INTEGER NOT NULL REFERENCES print_marks (id) ON DELETE CASCADE,
    -- The card by its oracle id, or its Scryfall id when it has none, so the printings count together.
    card TEXT NOT NULL,
    copies INTEGER NOT NULL CHECK (copies > 0),
    PRIMARY KEY (mark_id, card)
) STRICT;

CREATE TABLE feeds (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    added_at INTEGER NOT NULL,
    -- The newest successful read.
    read_at INTEGER,
    -- The last try of any kind.
    tried_at INTEGER,
    -- Why the last read failed.
    error TEXT
) STRICT;

CREATE TABLE stories (
    id INTEGER PRIMARY KEY,
    feed_id INTEGER NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
    -- The story's guid, or else its link.
    guid TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT,
    url TEXT NOT NULL,
    published_at INTEGER NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    -- The plain text cut for the card.
    excerpt TEXT NOT NULL DEFAULT '',
    -- The picture's key under img/news/.
    picture TEXT,
    full INTEGER NOT NULL DEFAULT 0 CHECK (full IN (0, 1)),
    satire INTEGER NOT NULL DEFAULT 0 CHECK (satire IN (0, 1)),
    UNIQUE (feed_id, guid)
) STRICT;

CREATE TABLE story_pictures (
    story_id INTEGER NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
    -- The hex SHA-256 of the picture's address, the name of the file under img/news/.
    key TEXT NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (story_id, key)
) STRICT;

CREATE TABLE spoilers (
    card_id TEXT PRIMARY KEY,
    -- When Aethertap first saw the card, in seconds; a card seen again keeps its first sighting.
    first_seen TEXT NOT NULL
) STRICT;

CREATE TABLE backups (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- The salt the key is derived with.
    salt BLOB NOT NULL,
    -- The Argon2id key the passphrase derives into; it travels only sealed inside a backup file.
    key BLOB NOT NULL,
    -- The number of backup files to keep.
    keep INTEGER NOT NULL DEFAULT 7 CHECK (keep BETWEEN 1 AND 365),
    -- Why the last backup failed.
    last_error TEXT,
    last_error_at INTEGER
) STRICT;

CREATE TABLE presets (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    user_id INTEGER REFERENCES users (id) ON DELETE CASCADE,
    sheet TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    updated_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL DEFAULT 0,
    -- The built-in preset: its layout is never saved over, renamed or deleted.
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1))
) STRICT;

CREATE TABLE exported_cards (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- The card by its oracle id, or its Scryfall id when it has none, so the printings count together.
    card TEXT NOT NULL,
    copies INTEGER NOT NULL CHECK (copies > 0),
    PRIMARY KEY (user_id, card)
) STRICT;

CREATE TABLE refused_prints (
    print_id INTEGER NOT NULL REFERENCES prints (id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (print_id, user_id)
) STRICT;

-- The two built-in roles, always ids 1 and 2: never renamed, never deleted.
INSERT INTO roles (id, name) VALUES (1, 'Admin'), (2, 'User');

CREATE INDEX cards_oracle ON cards (oracle_id);
CREATE INDEX deck_cards_deck ON deck_cards (deck_id, board, position);
CREATE INDEX decks_user ON decks (user_id);
CREATE INDEX prints_user ON prints (user_id);
CREATE INDEX game_seats_game ON game_seats (game);
CREATE INDEX game_seats_user ON game_seats (user);
CREATE INDEX live_game_users_user ON live_game_users (user);
CREATE INDEX devices_user ON devices (user_id);
CREATE INDEX print_marks_user ON print_marks (user_id);
CREATE INDEX story_pictures_key ON story_pictures (key);
CREATE UNIQUE INDEX presets_one_name ON presets (user_id, name);
CREATE UNIQUE INDEX presets_one_default ON presets (is_default) WHERE is_default = 1;
CREATE INDEX prints_sent_from ON prints (sent_from);
CREATE UNIQUE INDEX prints_one_waiting ON prints (sent_from, user_id) WHERE received = 'waiting';
CREATE UNIQUE INDEX decks_made_key ON decks (user_id, made_key);