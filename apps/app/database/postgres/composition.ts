import { Layer } from "effect";

import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { postgresSessionStore } from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresClient, postgresProbe } from "../../src/server/foundation/postgres.ts";
import type { DatabaseAdapter } from "../adapter.ts";

export const liveServices: DatabaseAdapter<Pick<Hyperdrive, "connectionString">>["liveServices"] = (
  env,
) =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide(postgresSessionStore)),
    postgresIdempotencyStore,
    postgresProbe,
  ).pipe(Layer.provide(postgresClient(env.DB.connectionString)), Layer.orDie);
