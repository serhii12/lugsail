-- Only the JSON answer is saved now, and a row with no body is still running.
-- allow: only template code before its first release wrote this column
ALTER TABLE idempotency_keys DROP COLUMN status;
-- allow: only template code before its first release wrote this column
ALTER TABLE idempotency_keys DROP COLUMN content_type;
-- allow: only template code before its first release wrote this column
ALTER TABLE idempotency_keys DROP COLUMN location;
-- allow: only template code before its first release wrote this column
ALTER TABLE idempotency_keys DROP COLUMN etag;
