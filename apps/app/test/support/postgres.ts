import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { withConnection } from "../../database/postgres/connect.ts";
import { cloneMigratedTemplate, dropDatabase } from "../../database/postgres/local-databases.ts";
import { appUrl, ownerUrl, superuserUrl } from "../../database/postgres/local.ts";
import type { TenantId, TenantScope } from "../../src/server/foundation/ids.ts";
import type { FindKey } from "../contracts/once.ts";
import { type Database, decodeAudit } from "./tenants-app.ts";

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

// A transaction with the settings of a tenant scope and no check of its own, to see what the database
// itself refuses. An empty tenant is what `asUser` sets.
export const withSettings = <A, E, R>(
  { tenantId, userId }: Pick<TenantScope, "userId"> & { readonly tenantId: TenantId | "" },
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> =>
  SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.andThen(
        sql`SELECT set_config('app.tenant_id', ${tenantId}, true),
                   set_config('app.user_id', ${userId}, true)`,
        program,
      ),
    ),
  );

export const asSuperuser = (url: string, statements: ReadonlyArray<string>): Promise<void> =>
  withConnection(url, (sql) =>
    Effect.forEach(statements, (statement) => sql.unsafe(statement), { discard: true }),
  );

// Starts the calls one after another while a transaction with `first` is open, each when the one before it
// ended or waits for a lock. Then the transaction ends. So the order never depends on who is faster.
export const duringTransaction = async <A>(
  url: string,
  first: (sql: SqlClient) => Effect.Effect<unknown, SqlError>,
  calls: ReadonlyArray<() => Promise<A>>,
): Promise<ReadonlyArray<PromiseSettledResult<A>>> => {
  const { running } = await withConnection(url, (sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* first(sql);

        let ended = 0;

        // A transaction keeps the first look at pg_stat_activity until this clears it.
        const waiting = Effect.andThen(
          sql`SELECT pg_stat_clear_snapshot()`,
          sql`SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );

        const started = yield* Effect.forEach(calls, (call, index) =>
          Effect.gen(function* () {
            const run = Promise.allSettled([call()]).then(([result]) => {
              ended += 1;

              return result;
            });

            while (ended + (yield* waiting).length <= index) {
              yield* Effect.sleep("10 millis");
            }

            return run;
          }),
        );

        return { running: started };
      }),
    ),
  );

  return Promise.all(running);
};

export const auditIn =
  (superuser: string): Database["audit"] =>
  async (tenantId) =>
    decodeAudit(
      await withConnection(
        superuser,
        (sql) => sql`SELECT name, agent_client_id AS "agentClientId" FROM audit_events
                     WHERE tenant_id = ${tenantId}::uuid ORDER BY id`,
      ),
    );

const decodeKeyTables = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ table: Schema.String, isUnique: Schema.Boolean })),
);

const decodeRows = Schema.decodeUnknownSync(Schema.Tuple([Schema.Struct({ n: Schema.Int })]));

// As the superuser, because the policies hide rows from every other role.
export const findKeyIn =
  (superuser: string): FindKey =>
  (key) =>
    withConnection(superuser, (sql) =>
      Effect.gen(function* () {
        const tables = yield* sql`SELECT c.relname AS "table", EXISTS (
              SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.oid AND i.indisunique AND i.indisvalid AND i.indexprs IS NULL
                AND k.attnum = ANY (i.indkey)
                AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
                    AND a.attname NOT IN ('user_id', 'request_key'))) AS "isUnique"
            FROM pg_class c JOIN pg_attribute k ON k.attrelid = c.oid AND k.attname = 'request_key'
            WHERE c.relkind IN ('r', 'p') ORDER BY c.relname`;

        const found = yield* Effect.forEach(decodeKeyTables(tables), (table) =>
          Effect.map(
            sql`SELECT count(*)::int AS n FROM ${sql(table.table)} WHERE request_key::text = ${key}`,
            (rows) => ({ ...table, rows: decodeRows(rows)[0].n }),
          ),
        );

        return found.filter(({ rows }) => rows > 0);
      }),
    );

// Ways in which the app role can be unsafe.
const UNSAFE_KINDS = [
  "bypass",
  "createrole",
  "table",
  "database",
  "schema_create",
  "database_create",
  "file_reader",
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
    `GRANT CREATE ON SCHEMA public TO ${name}_schema_create`,
    `GRANT CREATE ON DATABASE ${database} TO ${name}_database_create`,
    `ALTER DATABASE ${database} OWNER TO ${name}_database`,
    `GRANT pg_read_server_files TO ${name}_file_reader`,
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

// Tables that hold rows of a tenant, and `tenants` itself, that the database does not keep apart.
export const tablesWithoutPolicy = (url: string): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    Effect.map(
      sql`SELECT c.relname AS name
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND (c.relname = 'tenants' OR EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.oid AND NOT a.attisdropped AND a.attname = 'tenant_id'))
            AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
              -- For every command, and nothing but the comparison with the tenant.
              SELECT 1 FROM pg_policy p
              WHERE p.polrelid = c.oid AND p.polcmd = '*' AND p.polpermissive
                AND pg_get_expr(p.polqual, p.polrelid) = format(
                  '(%s = (NULLIF(current_setting(''app.tenant_id''::text, true), ''''::text))::uuid)',
                  CASE c.relname WHEN 'tenants' THEN 'id' ELSE 'tenant_id' END)
                AND (p.polwithcheck IS NULL OR pg_get_expr(p.polwithcheck, p.polrelid)
                  = pg_get_expr(p.polqual, p.polrelid))))
          ORDER BY c.relname`,
      (rows) => decodeNames(rows).map(({ name }) => name),
    ),
  );

// Postgres makes no index for a foreign key, so without one a delete of the parent reads the whole child.
// A unique index on a part of the columns is enough: it finds one row at most.
export const foreignKeysWithoutIndex = (url: string): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    Effect.map(
      sql`SELECT format('%s (%s)', f.conrelid::regclass, (
              SELECT string_agg(a.attname, ', ' ORDER BY k.place)
              FROM unnest(f.conkey) WITH ORDINALITY k (attnum, place)
              JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.attnum))
            COLLATE "C" AS name
          FROM pg_constraint f
          WHERE f.contype = 'f' AND NOT EXISTS (
            SELECT 1 FROM pg_index i
            -- Without the INCLUDE columns, which no search can use.
            CROSS JOIN LATERAL (SELECT (i.indkey::int2[])[0:i.indnkeyatts - 1] AS columns) k
            WHERE i.indrelid = f.conrelid AND i.indisvalid AND i.indpred IS NULL
              AND (k.columns[1:cardinality(f.conkey)] @> f.conkey
                OR (i.indisunique AND k.columns <@ f.conkey)))
          ORDER BY name`,
      (rows) => decodeNames(rows).map(({ name }) => name),
    ),
  );

// An index says why many nulls are fine: COMMENT ON INDEX x IS 'Many nulls: ...'.
export const uniqueIndexesOpenToNulls = (url: string): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    Effect.map(
      sql`SELECT format('%s (%s)', i.indexrelid::regclass, string_agg(a.attname, ', ' ORDER BY a.attnum))
            COLLATE "C" AS name
          FROM pg_index i
          JOIN pg_class c ON c.oid = i.indrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = c.oid
            AND a.attnum = ANY ((i.indkey::int2[])[0:i.indnkeyatts - 1])
          WHERE i.indisunique AND NOT i.indnullsnotdistinct AND NOT a.attnotnull
            AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
            AND coalesce(obj_description(i.indexrelid, 'pg_class'), '') !~ '^Many nulls: \\S'
            -- A partial index can leave the null rows out.
            AND NOT coalesce(
              strpos(pg_get_expr(i.indpred, c.oid), format('(%I IS NOT NULL)', a.attname)) > 0
                AND pg_get_expr(i.indpred, c.oid) !~ ' OR ', false)
          GROUP BY i.indexrelid
          ORDER BY name`,
      (rows) => decodeNames(rows).map(({ name }) => name),
    ),
  );
