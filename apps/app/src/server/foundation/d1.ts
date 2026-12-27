import { Effect, Layer } from "effect";

import { DatabaseProbe } from "./database-probe.ts";

export interface D1Sent {
  readonly all: () => Promise<{
    readonly results: ReadonlyArray<unknown>;
    readonly meta: { readonly changes: number };
  }>;
}

// One statement at a time, with no batch. The binding fits, and so does the way of a terminal, over REST.
// Nothing promises that a batch over REST is one transaction, so a store that needs one must ask for a
// D1Database. REST knows only text, so there is no null here, and SQL has to cast each number.
export interface D1OneByOne<Statement extends D1Sent = D1Sent> {
  readonly prepare: (sql: string) => Statement & {
    readonly bind: (...values: ReadonlyArray<string | number>) => Statement;
  };
}

export const d1Probe = (db: D1Database, newest: string): Layer.Layer<DatabaseProbe> =>
  Layer.succeed(DatabaseProbe)({
    check: Effect.promise(async () => {
      // A database that never ran a migration does not have the table, and to name it would fail.
      const table = await db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'")
        .first();

      const applied =
        table &&
        (await db.prepare("SELECT 1 FROM d1_migrations WHERE name = ?1").bind(newest).first());

      return applied ? "ready" : "schema-behind";
    }),
  });
