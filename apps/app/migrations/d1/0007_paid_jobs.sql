-- makes is the job that an order starts when it is paid, as JSON, and job_id says that it was started. It
-- has no foreign key, because an ended job is deleted after 30 days and must not start again.
ALTER TABLE orders ADD COLUMN makes TEXT;

ALTER TABLE orders ADD COLUMN job_id TEXT;

-- Set while the payment of its order is held. No runner takes such a job.
ALTER TABLE jobs ADD COLUMN held INTEGER NOT NULL DEFAULT 0;

-- allow: payments could not be turned on before this release, so no running release writes an order
CREATE TRIGGER orders_makes BEFORE INSERT ON orders
WHEN NEW.makes IS NULL OR NEW.input = '{}'
BEGIN
  SELECT RAISE(ABORT, 'An order names its job, and has input that nobody erased.');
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

-- allow: the next statement puts the guard back in the same step
DROP TRIGGER orders_terms;

-- The buyer gets what was on sale when they paid. Only what they typed may be erased, by hand.
-- allow: it refuses all that the one before did, but for input that becomes {}, which no release writes
CREATE TRIGGER orders_terms
BEFORE UPDATE OF id, request_key, action, input, title, page, back_to, amount, currency, created_at
ON orders
WHEN (NEW.input IS NOT OLD.input AND NEW.input <> '{}')
  OR NEW.id IS NOT OLD.id OR NEW.request_key IS NOT OLD.request_key
  OR NEW.action IS NOT OLD.action OR NEW.title IS NOT OLD.title
  OR NEW.page IS NOT OLD.page OR NEW.back_to IS NOT OLD.back_to
  OR NEW.amount IS NOT OLD.amount OR NEW.currency IS NOT OLD.currency
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'The terms of an order never change.');
END;

-- Input that is {} says that the buyer was erased, so the address goes with it and never comes back.
-- allow: no release writes {} as input, so no running release meets it
CREATE TRIGGER orders_erased BEFORE UPDATE OF input, email ON orders
WHEN NEW.input = '{}' AND NEW.email IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'An erased order has no address.');
END;

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_open ON orders (created_at) WHERE status = 'open';

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_paid_by ON orders (lower(email)) WHERE status = 'paid';
