// Runs short Postgres transactions with a time limit, and keeps tenants apart inside them.
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Statement } from "effect/sql/Statement";

import { DatabaseProbe } from "./database-probe.ts";

const CONNECT_TIMEOUT = "5 seconds";
const STATEMENT_TIMEOUT = "5s";

export interface TenantScope {
  readonly tenantId: string;
  readonly userId: string;
}

// One connection, for one request.
export const postgresClient = (connectionString: string): Layer.Layer<SqlClient, SqlError> =>
  PgClient.layer({
    url: Redacted.make(connectionString),
    maxConnections: 1,
    connectTimeout: CONNECT_TIMEOUT,
    // Hyperdrive documents named prepared statements only for `pg` and postgres.js.
    prepare: false,
  });

// A timestamptz parameter from Unix milliseconds.
export const timestamp = (milliseconds: number): Date => new Date(milliseconds);

// Runs the statements as one transaction in one round trip. Returns the rows of each.
export const oneStep = (
  sql: SqlClient,
  statements: ReadonlyArray<Statement<object>>,
): Effect.Effect<ReadonlyArray<ReadonlyArray<object>>, SqlError> =>
  sql
    .batch([
      // Local to the transaction. A session setting would leak to the next user of the connection.
      sql`SELECT set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
      ...statements,
    ])
    .pipe(Effect.map(([, ...results]) => results));

// Runs the program in one transaction that can see only this tenant's rows. After the
// transaction the setting is an empty string, so a policy must compare with
// nullif(current_setting('app.tenant_id', true), '').
//
// Never inside another transaction. There it would be a savepoint, and Postgres keeps these
// settings when a savepoint ends, so the rest of the outer transaction would run as this tenant.
export const inTenant = <A, E, R>(
  scope: TenantScope,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R | SqlClient> =>
  SqlClient.use((sql) =>
    Effect.flatMap(Effect.serviceOption(sql.transactionService), (open) =>
      Option.isSome(open)
        ? Effect.die(
            new Error(
              "inTenant cannot run inside a transaction. Finish that transaction first, or do the work in the scope that is already open.",
            ),
          )
        : sql.withTransaction(
            Effect.andThen(
              sql`SELECT set_config('app.tenant_id', ${scope.tenantId}, true),
                         set_config('app.user_id', ${scope.userId}, true),
                         set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
              program,
            ),
          ),
    ),
  );

const decodeRole = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ unsafe: Schema.Boolean })]),
);

export const postgresProbe: Layer.Layer<DatabaseProbe, never, SqlClient> = Layer.effect(
  DatabaseProbe,
)(
  Effect.map(SqlClient, (sql) => ({
    // Unsafe: the role is, or can become, one that skips row-level security or owns a table. An
    // owner can turn the policies off.
    check: oneStep(sql, [
      sql`SELECT EXISTS (
            SELECT 1 FROM pg_roles r
            WHERE (r.rolsuper OR r.rolbypassrls) AND pg_has_role(current_user, r.oid, 'MEMBER')
          ) OR EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind IN ('r', 'p')
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND pg_has_role(current_user, c.relowner, 'MEMBER')
          ) AS unsafe`,
    ]).pipe(
      Effect.flatMap(([rows]) => decodeRole(rows)),
      Effect.map(([role]) => (role.unsafe ? ("unsafe-role" as const) : ("ready" as const))),
      Effect.orDie,
    ),
  })),
);
