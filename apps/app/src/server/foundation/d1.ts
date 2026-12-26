import { Effect, Layer } from "effect";

import { DatabaseProbe } from "./database-probe.ts";

export const d1Probe = (db: D1Database): Layer.Layer<DatabaseProbe> =>
  Layer.succeed(DatabaseProbe)({
    check: Effect.promise(() => db.prepare("SELECT 1").first()).pipe(Effect.as("ready" as const)),
  });
