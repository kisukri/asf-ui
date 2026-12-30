-- a bot has to stay missing for a while before we forget who it belonged to
ALTER TABLE bots ADD COLUMN missing_since INTEGER;
ALTER TABLE bots ADD COLUMN missing_checked_at INTEGER;
-- set while farming is paused only because a task asked for it
ALTER TABLE bot_play_state ADD COLUMN resume_farming INTEGER NOT NULL DEFAULT 0;

-- app_names keeps the chinese name, other languages live here
CREATE TABLE app_names_i18n (
    app_id     INTEGER NOT NULL,
    lang       TEXT NOT NULL,
    name       TEXT,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (app_id, lang)
);

CREATE INDEX idx_tasks_connection ON playtime_tasks(connection_id, status);
CREATE INDEX idx_tasks_finished ON playtime_tasks(finished_at);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_login_ip ON audit_log(user_id, action, ip);
