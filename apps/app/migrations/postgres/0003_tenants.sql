-- A policy compares with nullif, because the setting is an empty string after its transaction.
-- The "mine" policies open a user's own rows, and only while no tenant is set.

CREATE TABLE tenants (
  id uuid PRIMARY KEY,
  name text CHECK (char_length(name) BETWEEN 1 AND 80),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  personal_of text COLLATE "C" UNIQUE,
  CHECK (name IS NOT NULL OR personal_of IS NOT NULL)
);

COMMENT ON TABLE tenants IS 'No scope: its own id is the tenant.';

CREATE TABLE members (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  user_id text COLLATE "C" NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 128),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX members_user ON members (user_id, tenant_id);

-- Nobody leaves their personal workspace. Checked at the commit, because each row needs the other.
ALTER TABLE tenants ADD CONSTRAINT tenants_personal_member
  FOREIGN KEY (id, personal_of) REFERENCES members (tenant_id, user_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION require_tenant_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    tenant := NEW.id;
  ELSE
    tenant := OLD.tenant_id;
  END IF;

  -- Two owners who go at once wait here for each other. Under READ COMMITTED the second one then sees
  -- that the first is gone. At a higher level its snapshot is too old to see that, so this is a real
  -- write and not just a lock: Postgres then refuses the second one with 40001.
  UPDATE tenants SET version = version WHERE id = tenant;

  IF NOT EXISTS (SELECT 1 FROM members WHERE tenant_id = tenant AND role = 'owner') THEN
    RAISE EXCEPTION 'A tenant needs an owner.'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tenants_owner';
  END IF;

  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER tenants_owner AFTER INSERT ON tenants
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_tenant_owner();

CREATE CONSTRAINT TRIGGER members_owner AFTER DELETE OR UPDATE ON members
  FOR EACH ROW WHEN (OLD.role = 'owner') EXECUTE FUNCTION require_tenant_owner();

-- request_key is the idempotency key of the request. Unlike the saved answer, it stays, so a request
-- never writes twice.
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  xact_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  user_id text COLLATE "C" NOT NULL,
  name text NOT NULL,
  details jsonb NOT NULL,
  request_key text COLLATE "C",
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A lower id can commit after a higher one. So read in this order, and only the rows whose xact_id is
-- below pg_snapshot_xmin(pg_current_snapshot()).
CREATE INDEX audit_events_cursor ON audit_events (tenant_id, xact_id, id);

CREATE UNIQUE INDEX audit_events_request ON audit_events (user_id, request_key)
  WHERE request_key IS NOT NULL;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE members ENABLE ROW LEVEL SECURITY;
ALTER TABLE members FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant ON tenants
  USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant ON members
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant ON audit_events
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY mine ON members FOR SELECT USING (
  nullif(current_setting('app.tenant_id', true), '') IS NULL
  AND user_id = current_setting('app.user_id', true)
);

CREATE POLICY mine ON tenants FOR SELECT USING (
  nullif(current_setting('app.tenant_id', true), '') IS NULL
  AND EXISTS (
    SELECT 1 FROM members
    WHERE members.tenant_id = tenants.id AND members.user_id = current_setting('app.user_id', true)
  )
);

CREATE POLICY mine ON audit_events FOR SELECT USING (
  nullif(current_setting('app.tenant_id', true), '') IS NULL
  AND user_id = current_setting('app.user_id', true)
);

-- No right to delete a tenant, to change a role, or to change or delete an event.
GRANT SELECT, INSERT, UPDATE (name, version) ON tenants TO lugsail_app;
GRANT SELECT, INSERT, DELETE ON members TO lugsail_app;
GRANT SELECT, INSERT ON audit_events TO lugsail_app;
