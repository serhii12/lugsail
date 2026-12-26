import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";

import { withConnection } from "../../database/postgres/connect.ts";
import { cloneMigratedTemplate, dropDatabase } from "../../database/postgres/local-databases.ts";
import { appUrl, ownerUrl, superuserUrl } from "../../database/postgres/local.ts";

export const createPostgres = async () => {
  const name = `lugsail_test_${randomUUID().replaceAll("-", "")}`;

  await cloneMigratedTemplate(name);

  return {
    app: appUrl(name),
    owner: ownerUrl(name),
    superuser: superuserUrl(name),
    dispose: () => dropDatabase(name),
  };
};

export const asSuperuser = (url: string, statements: ReadonlyArray<string>): Promise<void> =>
  withConnection(url, (sql) =>
    Effect.forEach(statements, (statement) => sql.unsafe(statement), { discard: true }),
  );

// Every way in which the app role can be unsafe.
export const UNSAFE_KINDS = [
  "bypass",
  "createrole",
  "table",
  "view",
  "sequence",
  "function",
  "schema",
  "database",
  "schema_create",
  "database_create",
  "file_reader",
  "program_runner",
  "data_reader",
  "truncate",
  "trigger",
  "references",
  "column_references",
];

// One role of each kind, and one more that can only become it. `name` is a prefix that no other
// test uses, short enough for the 63 characters of a Postgres name.
export const createUnsafeRoles = async (superuser: string, name: string) => {
  const roles = UNSAFE_KINDS.map((kind) => `${name}_${kind}`);
  const members = roles.map((role) => `${role}_member`);
  const { pathname } = new URL(superuser);
  const database = pathname.slice(1);

  await asSuperuser(superuser, [
    ...roles.map((role) => `CREATE ROLE ${role} LOGIN PASSWORD 'test'`),
    `ALTER ROLE ${name}_bypass BYPASSRLS`,
    `ALTER ROLE ${name}_createrole CREATEROLE`,
    // NOINHERIT: the role has no right of the group until it runs SET ROLE.
    ...roles.flatMap((role) => [
      `CREATE ROLE ${role}_member LOGIN NOINHERIT PASSWORD 'test'`,
      `GRANT ${role} TO ${role}_member`,
    ]),
    `CREATE SCHEMA ${name}`,
    `CREATE TABLE ${name}.t (user_id text)`,
    `ALTER TABLE ${name}.t OWNER TO ${name}_table`,
    `CREATE VIEW ${name}.v AS SELECT 1 AS n`,
    `ALTER VIEW ${name}.v OWNER TO ${name}_view`,
    `CREATE SEQUENCE ${name}.s`,
    `ALTER SEQUENCE ${name}.s OWNER TO ${name}_sequence`,
    `CREATE FUNCTION ${name}.f() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
    `ALTER FUNCTION ${name}.f() OWNER TO ${name}_function`,
    `CREATE SCHEMA ${name}_owned AUTHORIZATION ${name}_schema`,
    `GRANT CREATE ON SCHEMA public TO ${name}_schema_create`,
    `GRANT CREATE ON DATABASE ${database} TO ${name}_database_create`,
    `ALTER DATABASE ${database} OWNER TO ${name}_database`,
    `GRANT pg_read_server_files TO ${name}_file_reader`,
    `GRANT pg_execute_server_program TO ${name}_program_runner`,
    `GRANT pg_read_all_data TO ${name}_data_reader`,
    `GRANT TRUNCATE ON sessions TO ${name}_truncate`,
    `GRANT TRIGGER ON sessions TO ${name}_trigger`,
    `GRANT REFERENCES ON sessions TO ${name}_references`,
    `GRANT REFERENCES (id_hash) ON sessions TO ${name}_column_references`,
  ]);

  return {
    drop: () =>
      asSuperuser(superuser, [
        `ALTER DATABASE ${database} OWNER TO lugsail_owner`,
        `DROP OWNED BY ${roles.join(", ")} CASCADE`,
        `DROP SCHEMA ${name} CASCADE`,
        `DROP ROLE ${[...members, ...roles].join(", ")}`,
      ]),
  };
};

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

// A table with no scope column says why in its comment: COMMENT ON TABLE x IS 'No scope: ...'.
export const tablesWithoutScope = (url: string): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    Effect.map(
      sql`SELECT c.relname AS name
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND c.relname <> 'schema_migrations'
            AND coalesce(obj_description(c.oid, 'pg_class'), '') !~ '^No scope: \\S'
            AND NOT EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.oid AND NOT a.attisdropped
                AND a.attname IN ('tenant_id', 'owner_id', 'user_id'))
          ORDER BY c.relname`,
      (rows) => decodeNames(rows).map(({ name }) => name),
    ),
  );
