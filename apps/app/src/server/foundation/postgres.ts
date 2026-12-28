// Runs short Postgres transactions with a time limit, and keeps tenants apart inside them.
import { PgClient } from "@effect/sql-pg";
import { Effect, type Layer, Option, Redacted, Schema } from "effect";
import { BeginTransaction, SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Statement } from "effect/sql/Statement";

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
    // A pooler in transaction mode gives the next statement another connection.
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

// What the policies compare with. Which software acts is only for the audit rows.
type Scope = Pick<TenantScope, "tenantId" | "userId">;

// Reads in one transaction that can see only this tenant's rows. Postgres refuses a write in it. After
// the transaction the setting is an empty string, so a policy must compare with
// nullif(current_setting('app.tenant_id', true), '').
export const inTenant = <A, E, R>(
  { tenantId, userId }: Scope,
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
  { tenantId, userId }: Scope,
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
  { tenantId, userId }: Scope,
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
