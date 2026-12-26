-- Browser sessions.
--
-- The cookie holds a random token. Only its SHA-256 hash is stored, so a copy of this
-- table cannot be replayed as live sessions.
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
) STRICT;

CREATE INDEX sessions_user ON sessions (user_id);

-- One row per login redirect. Deleted on first use, so a callback cannot be replayed.
CREATE TABLE login_attempts ( -- allow: a sign-in in progress has no user yet. Rows expire in minutes.
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

-- Each login removes expired attempts. Without this index that DELETE scans the table.
CREATE INDEX login_attempts_expires ON login_attempts (expires_at);

-- Idempotency keys. A retried request with the same key gets the saved response.
-- status is NULL while the first request still runs. claim_id names the request that holds
-- the key: a claim with no answer lapses, and a retry takes it over with a new claim_id. Only a success (2xx) is saved, with the
-- headers a retry needs. Rows expire after 24 hours.
CREATE TABLE idempotency_keys (
  user_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  status INTEGER,
  body TEXT,
  content_type TEXT,
  location TEXT,
  etag TEXT,
  PRIMARY KEY (user_id, request_key)
) STRICT, WITHOUT ROWID;

-- Each claim removes expired keys. Without this index that DELETE scans the table.
CREATE INDEX idempotency_keys_claimed ON idempotency_keys (claimed_at);
