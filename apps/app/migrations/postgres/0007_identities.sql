-- Which user a sign-in provider means. A row never changes. link_note is null when a sign-in made the
-- row, and says who checked it when the owner role tied an identity to a user who was there already.
CREATE TABLE identities (
  issuer text COLLATE "C" NOT NULL
    CHECK (starts_with(issuer, 'https://') AND char_length(issuer) <= 2048),
  subject text COLLATE "C" NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  user_id text COLLATE "C" NOT NULL
    CHECK (user_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  link_note text CHECK (char_length(link_note) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);

COMMENT ON TABLE identities IS 'The record of each first sign-in. It has no audit event, because the user has no tenant yet.';

CREATE UNIQUE INDEX identities_first ON identities (user_id) WHERE link_note IS NULL;

-- No right to write link_note, so the app can never tie an identity to a user who has one.
GRANT SELECT, INSERT (issuer, subject, user_id) ON identities TO lugsail_app;
