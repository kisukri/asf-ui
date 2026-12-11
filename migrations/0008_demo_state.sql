CREATE TABLE demo_state (
    steam_id      TEXT PRIMARY KEY,
    data          TEXT NOT NULL,
    last_state    TEXT,
    in_game_since INTEGER,
    since_exact   INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT,
    checked_at    INTEGER NOT NULL
);
