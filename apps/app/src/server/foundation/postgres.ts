// Runs short Postgres transactions with a time limit, and keeps tenants apart inside them.
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { BeginTransaction, SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Statement } from "effect/sql/Statement";

import { DatabaseProbe } from "./database-probe.ts";
import type { TenantId, TenantScope, UserId } from "./ids.ts";

const CONNECT_TIMEOUT = "5 seconds";
const STATEMENT_TIMEOUT = "5s";

interface ClientOptions {
  readonly maxConnections?: number;
  // The certificate of the server, or of who signed it, in PEM. The connection is then always
  // encrypted and checked. Without it, the address decides.
  readonly ca?: string | undefined;
}

// With no options: one connection, for one request.
export const postgresClient = (
  connectionString: string,
  { maxConnections = 1, ca }: ClientOptions = {},
): Layer.Layer<SqlClient, SqlError> =>
  PgClient.layer({
    url: Redacted.make(connectionString),
    maxConnections,
    ssl: ca === undefined ? undefined : { ca },
    connectTimeout: CONNECT_TIMEOUT,
    // Hyperdrive documents named prepared statements only for `pg` and postgres.js.
    prepare: false,
  });

// A timestamptz parameter from Unix milliseconds.
export const timestamp = (milliseconds: number): Date => new Date(milliseconds);

// Every transaction here names READ COMMITTED, because a host can set another default for the role. A
// statement that waited for a lock must see what the other one wrote. At a higher level it would work
// with old rows, or fail with 40001.

// Runs the statements as one transaction in one round trip. Returns the rows of each.
export const oneStep = (
  sql: SqlClient,
  statements: ReadonlyArray<Statement<object>>,
): Effect.Effect<ReadonlyArray<ReadonlyArray<object>>, SqlError> =>
  sql
    .batch([
      // First, because Postgres takes a level only before the first query. It holds for this
      // transaction only: each one starts again with the default.
      sql`SET transaction_isolation = 'read committed'`,
      // Local to the transaction. A session setting would leak to the next user of the connection.
      sql`SELECT set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
      ...statements,
    ])
    .pipe(Effect.map(([, , ...results]) => results));

// Never inside another transaction. There it would be a savepoint, and Postgres keeps these
// settings when a savepoint ends, so the rest of the outer transaction would run in this scope.
const inScope = <A, E, R>(
  access: "READ ONLY" | "READ WRITE",
  tenantId: TenantId | "",
  userId: UserId,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> =>
  SqlClient.use((sql) =>
    Effect.flatMap(Effect.serviceOption(sql.transactionService), (open) =>
      Option.isSome(open)
        ? Effect.die(
            new Error(
              "A tenant scope cannot run inside a transaction. Finish that transaction first, or do the work in the scope that is already open.",
            ),
          )
        : sql
            .withTransaction(
              Effect.andThen(
                sql`SELECT set_config('app.tenant_id', ${tenantId}, true),
                           set_config('app.user_id', ${userId}, true),
                           set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
                program,
              ),
            )
            .pipe(
              Effect.provideService(
                BeginTransaction,
                `BEGIN ISOLATION LEVEL READ COMMITTED, ${access}`,
              ),
            ),
    ),
  );

// Reads in one transaction that can see only this tenant's rows. Postgres refuses a write in it. After
// the transaction the setting is an empty string, so a policy must compare with
// nullif(current_setting('app.tenant_id', true), '').
export const inTenant = <A, E, R>(
  { tenantId, userId }: TenantScope,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> => inScope("READ ONLY", tenantId, userId, program);

// The same with no tenant. It sees only what a policy opens to this user.
export const asUser = <A, E, R>(
  userId: UserId,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> => inScope("READ ONLY", "", userId, program);

const decodeRoles = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ role: Schema.String })),
);

interface Writers<Denied> {
  // `allowed` of the action.
  readonly allowed: ReadonlyArray<string>;
  // Makes the failure for someone who is not in the tenant, or whose role is not allowed.
  readonly refuse: (code: "not-found" | "forbidden") => Denied;
}

// Changes a tenant in one transaction. The changes of one tenant wait for each other, and only then is
// the role of the one who acts read. So it is never the role from before a removal that was still
// running, and no other change made here can take it away until this transaction ends. Someone who may
// not write is refused, and the program does not start.
export const writeInTenant = <A, E, R, Denied>(
  { tenantId, userId }: TenantScope,
  { allowed, refuse }: Writers<Denied>,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Denied | SqlError, R | SqlClient> =>
  inScope(
    "READ WRITE",
    tenantId,
    userId,
    Effect.gen(function* () {
      const sql = yield* SqlClient;

      const [, rows] = yield* sql.batch([
        sql`SELECT 1 FROM tenants WHERE id = ${tenantId} FOR NO KEY UPDATE`,
        // Apart from the lock, so that it sees what the others did until now.
        sql`SELECT role FROM members WHERE tenant_id = ${tenantId} AND user_id = ${userId}`,
      ]);

      const [member] = yield* Effect.orDie(decodeRoles(rows));

      if (member === undefined) {
        return yield* Effect.fail(refuse("not-found"));
      }

      return allowed.includes(member.role)
        ? yield* program
        : yield* Effect.fail(refuse("forbidden"));
    }),
  );

// Makes a tenant that does not exist yet, so nobody has a role in it. Never a way around the check of
// `writeInTenant`: it refuses a tenant that is there.
export const inNewTenant = <A, E, R>(
  { tenantId, userId }: TenantScope,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> =>
  inScope(
    "READ WRITE",
    tenantId,
    userId,
    SqlClient.use((sql) =>
      Effect.flatMap(sql`SELECT 1 FROM tenants WHERE id = ${tenantId}`, (found) =>
        found.length === 0
          ? program
          : Effect.die(new Error("This tenant exists. Change it with writeInTenant.")),
      ),
    ),
  );

const RoleRisks = Schema.Struct({
  // Skips row-level security.
  bypasses: Schema.Boolean,
  // Can give roles, itself included, to anyone.
  managesRoles: Schema.Boolean,
  // Owns something in this database, or the database. An owner can turn the policies off.
  owns: Schema.Boolean,
  // Can make new objects, which it would then own.
  creates: Schema.Boolean,
  // Is a member of a role that Postgres ships, such as pg_execute_server_program.
  hasServerRole: Schema.Boolean,
  // Has more than SELECT, INSERT, UPDATE and DELETE on a table.
  hasExtraRights: Schema.Boolean,
  // Signs in as one role and acts as another. RESET ROLE would undo that.
  switches: Schema.Boolean,
});

export type RoleRisks = typeof RoleRisks.Type;

const decodeRisks = Schema.decodeUnknownEffect(Schema.Array(RoleRisks));

// What makes a role unsafe for the app, counting every role that it can become. Null means the
// role that this connection signed in as. Finds nothing when the role does not exist.
export const findRoleRisks = (
  sql: SqlClient,
  role: string | null,
): Effect.Effect<Option.Option<RoleRisks>, SqlError> =>
  oneStep(sql, [
    sql`SELECT
          bool_or(r.rolsuper OR r.rolbypassrls) AS bypasses,
          bool_or(r.rolcreaterole) AS "managesRoles",
          bool_or(EXISTS (
            SELECT 1 FROM pg_shdepend d
            WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o'
              AND (d.dbid = db.oid
                OR (d.classid = 'pg_database'::regclass AND d.objid = db.oid))
          )) AS owns,
          bool_or(has_database_privilege(r.oid, db.oid, 'CREATE') OR EXISTS (
            SELECT 1 FROM pg_namespace n
            WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
              AND has_schema_privilege(r.oid, n.oid, 'CREATE')
          )) AS creates,
          bool_or(r.rolname ~ '^pg_') AS "hasServerRole",
          bool_or(EXISTS (
            SELECT 1 FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN LATERAL (
              SELECT c.relacl AS acl
              UNION ALL SELECT a.attacl FROM pg_attribute a WHERE a.attrelid = c.oid
            ) granted
            CROSS JOIN LATERAL aclexplode(granted.acl) one
            WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
              AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
              AND one.grantee IN (0, r.oid)
              AND one.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
              -- Not the tables of an extension: pg_net gives everyone all rights on its own.
              AND NOT EXISTS (
                SELECT 1 FROM pg_depend e
                WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')
          )) AS "hasExtraRights",
          bool_or((${role}::text IS NULL AND session_user <> current_user) OR EXISTS (
            SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) setting
            WHERE s.setrole IN (0, app.oid) AND s.setdatabase IN (0, db.oid)
              AND setting LIKE 'role=%'
          )) AS switches
        FROM pg_roles app
        JOIN pg_roles r ON pg_has_role(app.oid, r.oid, 'MEMBER')
        JOIN pg_database db ON db.datname = current_database()
        WHERE app.rolname = coalesce(${role}, session_user)
        GROUP BY app.oid`,
  ]).pipe(
    Effect.flatMap(([rows]) => Effect.orDie(decodeRisks(rows))),
    Effect.map(([risks]) => Option.fromNullishOr(risks)),
  );

const hasRows = (sql: SqlClient, statement: Statement<object>): Effect.Effect<boolean, SqlError> =>
  Effect.map(oneStep(sql, [statement]), ([rows = []]) => rows.length > 0);

const checkDatabase = Effect.fnUntraced(function* (sql: SqlClient, newest: string) {
  const risks = yield* findRoleRisks(sql, null);

  if (Option.isNone(risks) || Object.values(risks.value).includes(true)) {
    return "unsafe-role";
  }

  // Asked first, because a statement that names a table which is not there fails. `migrate` makes the
  // table and lets the app role read it.
  const canRead = yield* hasRows(
    sql,
    sql`SELECT 1 WHERE has_table_privilege(to_regclass('schema_migrations'), 'SELECT')`,
  );

  const isApplied =
    canRead && (yield* hasRows(sql, sql`SELECT 1 FROM schema_migrations WHERE name = ${newest}`));

  return isApplied ? "ready" : "schema-behind";
});

export const postgresProbe = (newest: string): Layer.Layer<DatabaseProbe, never, SqlClient> =>
  Layer.effect(DatabaseProbe)(
    Effect.map(SqlClient, (sql) => ({ check: Effect.orDie(checkDatabase(sql, newest)) })),
  );
