-- Local development only. These passwords are public, so never create these roles on a server.
CREATE ROLE lugsail_owner LOGIN CREATEDB PASSWORD 'dev-only-owner';

CREATE ROLE lugsail_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'dev-only-app';

-- Lets the owner drop a local database that still has open connections.
GRANT pg_signal_backend TO lugsail_owner;
