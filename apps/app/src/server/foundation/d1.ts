import { Effect, Layer } from "effect";

import { DatabaseProbe } from "./database-probe.ts";

export const d1Probe = (db: D1Database): Layer.Layer<DatabaseProbe> =>
  Layer.succeed(DatabaseProbe)({
    check: (newest) =>
      Effect.promise(async () => {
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
