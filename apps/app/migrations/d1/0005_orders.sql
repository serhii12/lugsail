-- version goes up each time that an answer of Stripe is saved, also when it changes nothing.
CREATE TABLE orders ( -- allow: the buyer has no account. Whoever has the id may read whether it is paid
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL,
  input TEXT NOT NULL,
  title TEXT NOT NULL,
  page TEXT NOT NULL,
  back_to TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  checkout_session_id TEXT UNIQUE,
  payment_id TEXT UNIQUE,
  email TEXT,
  asked_at INTEGER,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  CHECK ((status IN ('paid', 'refunded', 'disputed')) = (payment_id IS NOT NULL)),
  CHECK ((paid_at IS NULL) = (payment_id IS NULL)),
  CHECK (status = 'open' OR checkout_session_id IS NOT NULL)
) STRICT;

CREATE TRIGGER orders_start BEFORE INSERT ON orders
WHEN NEW.status <> 'open'
BEGIN
  SELECT RAISE(ABORT, 'An order starts open.');
END;

-- Must match ORDER_MOVES in business/orders/orders.ts.
CREATE TRIGGER orders_moves BEFORE UPDATE OF status ON orders
WHEN NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (VALUES
  ('open', 'paid'), ('open', 'expired'), ('open', 'refunded'), ('open', 'disputed'),
  ('paid', 'refunded'), ('paid', 'disputed'),
  ('refunded', 'paid'), ('refunded', 'disputed'),
  ('disputed', 'paid'), ('disputed', 'refunded')
)
BEGIN
  SELECT RAISE(ABORT, 'An order cannot make this move.');
END;

-- Or an older answer of Stripe could land after a newer one.
CREATE TRIGGER orders_version BEFORE UPDATE OF status, version ON orders
WHEN NEW.version < OLD.version OR (NEW.status <> OLD.status AND NEW.version = OLD.version)
BEGIN
  SELECT RAISE(ABORT, 'The version of an order goes up with each move, and never down.');
END;

CREATE TRIGGER orders_stay BEFORE DELETE ON orders
BEGIN
  SELECT RAISE(ABORT, 'An order is never removed.');
END;

-- A second session or payment for one order could take the money twice.
CREATE TRIGGER orders_once BEFORE UPDATE OF checkout_session_id, payment_id ON orders
WHEN (OLD.checkout_session_id IS NOT NULL AND NEW.checkout_session_id IS NOT OLD.checkout_session_id)
  OR (OLD.payment_id IS NOT NULL AND NEW.payment_id IS NOT OLD.payment_id)
BEGIN
  SELECT RAISE(ABORT, 'An order keeps its session and its payment.');
END;

-- The buyer gets what was on sale when they paid.
CREATE TRIGGER orders_terms
BEFORE UPDATE OF id, request_key, action, input, title, page, back_to, amount, currency, created_at
ON orders
BEGIN
  SELECT RAISE(ABORT, 'The terms of an order never change.');
END;

CREATE TABLE order_events ( -- allow: an order has no tenant and no user
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders (id),
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  details TEXT NOT NULL CHECK (json_valid(details)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (order_id, version)
) STRICT;

CREATE TRIGGER order_events_final BEFORE UPDATE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'An event never changes.');
END;

CREATE TRIGGER order_events_stay BEFORE DELETE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'An event is never removed.');
END;
