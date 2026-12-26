CREATE TABLE tenants ( -- allow: its own id is the tenant
  id TEXT PRIMARY KEY,
  name TEXT CHECK (length(name) BETWEEN 1 AND 80),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  personal_of TEXT UNIQUE,
  CHECK (name IS NOT NULL OR personal_of IS NOT NULL)
) STRICT;

CREATE TABLE members (
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  user_id TEXT NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  PRIMARY KEY (tenant_id, user_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX members_user ON members (user_id, tenant_id);

-- Only when an owner goes. A tenant and its first owner are two rows, and a trigger runs before the
-- second one exists, so the app adds both in one batch.
CREATE TRIGGER members_owner BEFORE DELETE ON members
WHEN OLD.role = 'owner' AND NOT EXISTS (
  SELECT 1 FROM members
  WHERE tenant_id = OLD.tenant_id AND role = 'owner' AND user_id <> OLD.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'A tenant needs an owner.');
END;

-- Not a foreign key: D1 answers one that fails at the commit with an internal error.
CREATE TRIGGER members_personal BEFORE DELETE ON members
WHEN EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id AND personal_of = OLD.user_id)
BEGIN
  SELECT RAISE(ABORT, 'Nobody leaves their personal workspace.');
END;

CREATE TRIGGER members_final BEFORE UPDATE ON members
BEGIN
  SELECT RAISE(ABORT, 'A role never changes. Remove the member and add them again.');
END;

CREATE TRIGGER tenants_stay BEFORE DELETE ON tenants
BEGIN
  SELECT RAISE(ABORT, 'A tenant is never removed.');
END;

-- request_key is the idempotency key of the request. Unlike the saved answer, it stays, so a request
-- never writes twice.
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants (id),
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  details TEXT NOT NULL CHECK (json_valid(details)),
  request_key TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
) STRICT;

CREATE TRIGGER audit_events_final BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'An event never changes.');
END;

CREATE TRIGGER audit_events_stay BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'An event is never removed.');
END;

CREATE INDEX audit_events_cursor ON audit_events (tenant_id, id);

CREATE UNIQUE INDEX audit_events_request ON audit_events (user_id, request_key)
  WHERE request_key IS NOT NULL;
