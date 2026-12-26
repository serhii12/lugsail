-- One session for each browser. Null for a session that started before this column.
ALTER TABLE sessions ADD COLUMN browser_hash text;

CREATE UNIQUE INDEX sessions_browser ON sessions (browser_hash);
