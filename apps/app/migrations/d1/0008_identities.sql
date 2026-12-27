-- Which user a sign-in provider means. A row never changes. link_note is null when a sign-in made the
-- row, and says who checked it when a person tied an identity to a user who was there already.
-- The record of each first sign-in. It has no audit event, because the user has no tenant yet.
CREATE TABLE identities (
  issuer TEXT NOT NULL CHECK (issuer GLOB 'https://*' AND length(issuer) <= 2048),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  user_id TEXT NOT NULL CHECK (length(user_id) = 36 AND user_id = lower(user_id)),
  link_note TEXT CHECK (length(link_note) BETWEEN 1 AND 200),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (issuer, subject)
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX identities_first ON identities (user_id) WHERE link_note IS NULL;

CREATE TRIGGER identities_final BEFORE UPDATE ON identities
BEGIN
  SELECT RAISE(ABORT, 'An identity never changes.');
END;

-- INSERT OR REPLACE gets past this one, so no store may use it.
CREATE TRIGGER identities_stay BEFORE DELETE ON identities
BEGIN
  SELECT RAISE(ABORT, 'An identity is never removed.');
END;
