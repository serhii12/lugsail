-- One session for each browser. Null for a session that started before this column.
ALTER TABLE sessions ADD COLUMN browser_hash TEXT;

-- allow: the column is new, so the running release leaves it null, and null values do not collide
CREATE UNIQUE INDEX sessions_browser ON sessions (browser_hash);
