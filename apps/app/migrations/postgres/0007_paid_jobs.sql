-- makes is the job that an order starts when it is paid, as JSON, and job_id says that it was started. It
-- has no foreign key, because an ended job is deleted after 30 days and must not start again.
ALTER TABLE orders ADD COLUMN makes text, ADD COLUMN job_id text COLLATE "C";

-- Set while the payment of its order is held. No runner takes such a job.
ALTER TABLE jobs ADD COLUMN held boolean NOT NULL DEFAULT false;

CREATE FUNCTION guard_order_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.makes IS NULL THEN
    RAISE EXCEPTION 'An order names the job that makes what was paid for.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Input that is {} says that the buyer was erased, so the address goes with it and never comes back.
  IF NEW.input = '{}' AND (TG_OP = 'INSERT' OR NEW.email IS NOT NULL) THEN
    RAISE EXCEPTION 'An erased order has no address, and no new one is erased.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status = 'paid' AND NEW.job_id IS NULL THEN
    RAISE EXCEPTION 'A paid order has started its job.' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.job_id IS NOT NULL AND NEW.job_id IS DISTINCT FROM OLD.job_id THEN
    RAISE EXCEPTION 'An order starts one job.' USING ERRCODE = 'check_violation';
  END IF;

  -- The app has no right to change these. This holds the owner too, who may only erase what a buyer typed.
  IF TG_OP = 'UPDATE' AND ((NEW.input <> OLD.input AND NEW.input <> '{}')
    OR (NEW.id, NEW.request_key, NEW.action, NEW.title, NEW.page, NEW.back_to, NEW.amount,
        NEW.currency, NEW.created_at, NEW.makes)
      IS DISTINCT FROM
       (OLD.id, OLD.request_key, OLD.action, OLD.title, OLD.page, OLD.back_to, OLD.amount,
        OLD.currency, OLD.created_at, OLD.makes)) THEN
    RAISE EXCEPTION 'The terms of an order never change.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;

-- allow: payments could not be turned on before this release, so no running release writes an order
CREATE TRIGGER orders_job BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION guard_order_job();

-- Only an order that never got a place to pay may go. Stripe closes a session after a day at the latest,
-- so by then nobody can pay for it.
CREATE FUNCTION guard_order_removal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' OR OLD.checkout_session_id IS NOT NULL
    OR OLD.created_at > now() - interval '24 hours' THEN
    RAISE EXCEPTION 'Only an old order with no place to pay is removed.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN OLD;
END
$$;

-- allow: no release could remove an order before
CREATE TRIGGER orders_removal BEFORE DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION guard_order_removal();

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_open ON orders (created_at) WHERE status = 'open';

-- allow: the table is empty, because payments could not be turned on before this release
CREATE INDEX orders_paid_by ON orders (lower(email COLLATE "C")) WHERE status = 'paid';

GRANT UPDATE (job_id), DELETE ON orders TO lugsail_app;

GRANT UPDATE (held) ON jobs TO lugsail_app;
