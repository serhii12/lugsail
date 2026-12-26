-- input, action, amount and the other terms of an order have no right to change, so the buyer gets
-- what was on sale when they paid. version goes up each time that an answer of Stripe is
-- saved, also when it changes nothing.
CREATE TABLE orders (
  id text COLLATE "C" PRIMARY KEY,
  request_key text COLLATE "C" NOT NULL UNIQUE,
  action text NOT NULL,
  input text NOT NULL,
  title text NOT NULL,
  page text NOT NULL,
  back_to text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  checkout_session_id text COLLATE "C" UNIQUE,
  payment_id text COLLATE "C" UNIQUE,
  email text,
  asked_at timestamptz,
  created_at timestamptz NOT NULL,
  paid_at timestamptz,
  CONSTRAINT orders_payment
    CHECK ((status IN ('paid', 'refunded', 'disputed')) = (payment_id IS NOT NULL)),
  CONSTRAINT orders_paid_at CHECK ((paid_at IS NULL) = (payment_id IS NULL)),
  CONSTRAINT orders_session CHECK (status = 'open' OR checkout_session_id IS NOT NULL)
);

COMMENT ON TABLE orders IS 'No scope: the buyer has no account. Whoever has the id may read whether it is paid.';

-- Must match ORDER_MOVES in business/orders/orders.ts.
CREATE FUNCTION guard_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' THEN
      RAISE EXCEPTION 'An order starts open.' USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
    ('open', 'paid'), ('open', 'expired'), ('open', 'refunded'), ('open', 'disputed'),
    ('paid', 'refunded'), ('paid', 'disputed'),
    ('refunded', 'paid'), ('refunded', 'disputed'),
    ('disputed', 'paid'), ('disputed', 'refunded')
  ) THEN
    RAISE EXCEPTION 'An order cannot make this move.' USING ERRCODE = 'check_violation';
  END IF;

  -- Or an older answer of Stripe could land after a newer one.
  IF NEW.version < OLD.version OR (NEW.status <> OLD.status AND NEW.version = OLD.version) THEN
    RAISE EXCEPTION 'The version of an order goes up with each move, and never down.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- A second session or payment for one order could take the money twice.
  IF (OLD.checkout_session_id IS NOT NULL
      AND NEW.checkout_session_id IS DISTINCT FROM OLD.checkout_session_id)
    OR (OLD.payment_id IS NOT NULL AND NEW.payment_id IS DISTINCT FROM OLD.payment_id) THEN
    RAISE EXCEPTION 'An order keeps its session and its payment.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER orders_guard BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION guard_order();

CREATE TABLE order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  xact_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  order_id text COLLATE "C" NOT NULL REFERENCES orders (id),
  version integer NOT NULL,
  name text NOT NULL,
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, version)
);

COMMENT ON TABLE order_events IS 'No scope: an order has no tenant and no user.';

-- A lower id can commit after a higher one, as in audit_events.
CREATE INDEX order_events_cursor ON order_events (xact_id, id);

GRANT SELECT, INSERT,
  UPDATE (status, version, checkout_session_id, payment_id, email, asked_at, paid_at)
  ON orders TO lugsail_app;
GRANT SELECT, INSERT ON order_events TO lugsail_app;
