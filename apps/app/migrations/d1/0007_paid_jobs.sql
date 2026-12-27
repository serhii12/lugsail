-- makes is the job that an order starts when it is paid, as JSON, and job_id says that it was started. It
-- has no foreign key, because an ended job is deleted after 30 days and must not start again.
ALTER TABLE orders ADD COLUMN makes TEXT;

ALTER TABLE orders ADD COLUMN job_id TEXT;

-- allow: payments could not be turned on before this release, so no running release writes an order
CREATE TRIGGER orders_makes BEFORE INSERT ON orders
WHEN NEW.makes IS NULL
BEGIN
  SELECT RAISE(ABORT, 'An order names the job that makes what was paid for.');
END;

-- allow: payments could not be turned on before this release, so no running release writes an order
CREATE TRIGGER orders_job BEFORE UPDATE OF status, makes, job_id ON orders
WHEN NEW.makes IS NOT OLD.makes
  OR (NEW.status = 'paid' AND NEW.job_id IS NULL)
  OR (OLD.job_id IS NOT NULL AND NEW.job_id IS NOT OLD.job_id)
BEGIN
  SELECT RAISE(ABORT, 'A paid order has started its one job.');
END;

-- allow: the next statement puts the guard back in the same step
DROP TRIGGER orders_stay;

-- Only an order that never got a place to pay may go. Stripe closes a session after a day at the latest,
-- so by then nobody can pay for it.
-- allow: it refuses all that the one before did, but for an order that nobody can pay
CREATE TRIGGER orders_stay BEFORE DELETE ON orders
WHEN OLD.status <> 'open' OR OLD.checkout_session_id IS NOT NULL
  OR OLD.created_at > (unixepoch() - 24 * 60 * 60) * 1000
BEGIN
  SELECT RAISE(ABORT, 'Only an old order with no place to pay is removed.');
END;

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_open ON orders (created_at) WHERE status = 'open';

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_paid_by ON orders (lower(email)) WHERE status = 'paid';
