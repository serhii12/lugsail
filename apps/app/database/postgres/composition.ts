import { Layer } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { AppServices } from "../../src/server/app/services.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import {
  postgresIdentityStore,
  postgresSessionStore,
} from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { postgresMemberStore } from "../../src/server/business/members/internal/stores/postgres.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { postgresTenantStore } from "../../src/server/business/tenants/internal/stores/postgres.ts";
import { postgresProbe } from "../../src/server/foundation/postgres-probe.ts";

// The stores that a command of a person needs.
export const operatorStores = Layer.merge(postgresSessionStore, postgresJobStore);

// The stores and the readiness check, all on this client.
export const servicesOn = (client: Layer.Layer<SqlClient, SqlError>): Layer.Layer<AppServices> =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide([postgresIdentityStore, postgresSessionStore])),
    postgresIdempotencyStore,
    postgresJobStore,
    postgresMemberStore,
    postgresTenantStore,
    postgresOrderStore,
    postgresProbe(NEWEST_MIGRATION),
  ).pipe(Layer.provide(client), Layer.orDie);
