import { Layer } from "effect";

import type { Services } from "../../src/server/app/services.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { postgresSessionStore } from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresClient, postgresProbe } from "../../src/server/foundation/postgres.ts";

export const liveServices = (env: {
  readonly DB: Pick<Hyperdrive, "connectionString">;
}): Layer.Layer<Services> =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide(postgresSessionStore)),
    postgresIdempotencyStore,
    postgresProbe,
  ).pipe(Layer.provide(postgresClient(env.DB.connectionString)), Layer.orDie);
