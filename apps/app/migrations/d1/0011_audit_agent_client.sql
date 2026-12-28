-- The software that made the change, as its access token named it. Null is a person in a browser, or a row
-- from before this migration. Those two cannot be told apart.
-- allow: old rows are null, and null passes this check
ALTER TABLE audit_events ADD COLUMN agent_client_id TEXT CHECK (length(agent_client_id) BETWEEN 1 AND 512);
