import { Layer } from "effect";

import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { postgresSessionStore } from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { postgresMemberStore } from "../../src/server/business/members/internal/stores/postgres.ts";
import { ordersLayer } from "../../src/server/business/orders/internal/service.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { postgresTenantStore } from "../../src/server/business/tenants/internal/stores/postgres.ts";
import { postgresClient, postgresProbe } from "../../src/server/foundation/postgres.ts";
import type { DatabaseAdapter } from "../adapter.ts";

export const liveServices: DatabaseAdapter<Pick<Hyperdrive, "connectionString">>["liveServices"] = (
  env,
) =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide(postgresSessionStore)),
    postgresIdempotencyStore,
    postgresJobStore,
    postgresMemberStore,
    postgresTenantStore,
    ordersLayer(null).pipe(Layer.provide(postgresOrderStore)),
    postgresProbe(NEWEST_MIGRATION),
  ).pipe(Layer.provide(postgresClient(env.DB.connectionString)), Layer.orDie);
