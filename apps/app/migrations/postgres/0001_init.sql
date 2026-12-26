-- The app role gets rights table by table, so a new table is closed until its migration opens it.

-- Only the SHA-256 hash of a session token is stored, so a copy of this table opens no session.
CREATE TABLE sessions (
  id_hash text PRIMARY KEY,
  user_id text NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);

CREATE INDEX sessions_user ON sessions (user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO lugsail_app;

CREATE TABLE login_attempts (
  state text PRIMARY KEY,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  return_to text NOT NULL,
  expires_at timestamptz NOT NULL
);

COMMENT ON TABLE login_attempts IS 'No scope: a sign-in in progress has no user yet. Rows expire in minutes.';

CREATE INDEX login_attempts_expires ON login_attempts (expires_at);

-- UPDATE is for the row locks that the cleanup takes.
GRANT SELECT, INSERT, UPDATE, DELETE ON login_attempts TO lugsail_app;

-- status is null while the first request still runs. body is text, not jsonb, because a retry
-- must get the same bytes back.
CREATE TABLE idempotency_keys (
  user_id text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  claim_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL,
  status integer,
  body text,
  content_type text,
  location text,
  etag text,
  PRIMARY KEY (user_id, request_key)
);

CREATE INDEX idempotency_keys_claimed ON idempotency_keys (claimed_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO lugsail_app;
