CREATE TABLE app_covers (
    app_id     INTEGER PRIMARY KEY,
    type       TEXT,
    image      BLOB,
    expires_at INTEGER NOT NULL
);
