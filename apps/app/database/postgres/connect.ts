import { PgClient } from "@effect/sql-pg";
import { Effect, Predicate, Redacted } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

const NO_TLS = "The server does not support TLS";

const isLocal = (url: string): boolean =>
  URL.canParse(url) && new URL(url).hostname === "127.0.0.1";

const causeOf = ({ reason }: SqlError): { readonly code: string; readonly message: string } => {
  const { cause } = reason;

  return cause instanceof Error
    ? { code: "code" in cause ? String(cause.code) : "", message: cause.message }
    : { code: "", message: "" };
};

const noConnection = (url: string, why: string): string => {
  const hint = isLocal(url) ? " For local work, run: docker compose up -d --wait" : "";

  return `Cannot connect to Postgres (${why}).${hint}`;
};

// No address and no driver message for a failed connection: both can hold a piece of a password
// that was not encoded.
const describe = (url: string, error: SqlError): string => {
  const { code, message } = causeOf(error);

  if (Predicate.isTagged(error.reason, "ConnectionError")) {
    return noConnection(url, message === NO_TLS ? NO_TLS : code || "no error code");
  }

  if (Predicate.isTagged(error.reason, "AuthenticationError")) {
    return `Postgres refused the user or the password (${code}).`;
  }

  return code === "3D000"
    ? "Postgres has no database with that name (3D000)."
    : `Postgres refused a statement: ${message}`;
};

// One direct connection, for scripts and tests. The Worker never uses this.
export const withConnection = <A>(
  url: string,
  program: (sql: SqlClient) => Effect.Effect<A, SqlError>,
): Promise<A> =>
  Effect.runPromise(
    SqlClient.use(program).pipe(
      Effect.provide(PgClient.layer({ url: Redacted.make(url), maxConnections: 1 })),
      // Without the cause: Node prints it, and it holds the address.
      Effect.catchTag("SqlError", (error) => Effect.die(new Error(describe(url, error)))),
    ),
  );
