CREATE TABLE bot_creations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id INTEGER NOT NULL REFERENCES asf_connections(id) ON DELETE CASCADE,
    name          TEXT NOT NULL COLLATE NOCASE,
    creator_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assign_to     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    method        TEXT NOT NULL,
    check_after   INTEGER NOT NULL,
    UNIQUE (connection_id, name)
);
CREATE INDEX idx_bot_creations_creator ON bot_creations(creator_id);
