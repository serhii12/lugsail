-- The software that made the change, as its access token named it.
ALTER TABLE audit_events ADD COLUMN agent_client_id text COLLATE "C";

-- NOT VALID, or Postgres reads the whole table while nobody else can use it. No VALIDATE has to follow: every
-- row from before is null, which fits, and each new row is checked.
-- allow: the running release leaves the column null, and null passes this check
ALTER TABLE audit_events ADD CONSTRAINT audit_events_agent_client_id_check
  CHECK (char_length(agent_client_id) BETWEEN 1 AND 512) NOT VALID;

COMMENT ON COLUMN audit_events.agent_client_id IS
  'Null is a person in a browser, or a row from before this migration. Those two cannot be told apart.';
