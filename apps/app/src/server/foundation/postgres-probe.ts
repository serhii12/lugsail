// The readiness check on Postgres.
import { Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { Statement } from "effect/sql/Statement";

import { DatabaseProbe } from "./database-probe.ts";
import { findRoleRisks } from "./postgres-role.ts";
import { oneStep } from "./postgres.ts";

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
