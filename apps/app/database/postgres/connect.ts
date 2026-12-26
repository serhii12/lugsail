import { PgClient } from "@effect/sql-pg";
import { Effect, Predicate, Redacted } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

const reasonOf = ({ reason }: SqlError): string =>
  reason.cause instanceof Error ? reason.cause.message : reason.name;

const describe = (url: string, error: SqlError): string => {
  const { host } = new URL(url);

  return Predicate.isTagged(error.reason, "ConnectionError")
    ? `Cannot reach Postgres at ${host}. For local work, run: docker compose up -d --wait`
    : `Postgres at ${host} refused a statement: ${reasonOf(error)}`;
};

// One direct connection, for scripts and tests. The Worker never uses this.
export const withConnection = <A>(
  url: string,
  program: (sql: SqlClient) => Effect.Effect<A, SqlError>,
): Promise<A> =>
  Effect.runPromise(
    SqlClient.use(program).pipe(
      Effect.provide(PgClient.layer({ url: Redacted.make(url), maxConnections: 1 })),
      Effect.catchTag("SqlError", (error) =>
        Effect.die(new Error(describe(url, error), { cause: error })),
      ),
    ),
  );
