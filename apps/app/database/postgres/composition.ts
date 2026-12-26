import { Layer } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { Services } from "../../src/server/app/services.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { postgresSessionStore } from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresMemberStore } from "../../src/server/business/members/internal/stores/postgres.ts";
import { postgresTenantStore } from "../../src/server/business/tenants/internal/stores/postgres.ts";
import { postgresProbe } from "../../src/server/foundation/postgres-probe.ts";

// The stores and the readiness check, all on this client.
export const servicesOn = (client: Layer.Layer<SqlClient, SqlError>): Layer.Layer<Services> =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide(postgresSessionStore)),
    postgresIdempotencyStore,
    postgresMemberStore,
    postgresTenantStore,
    postgresProbe(NEWEST_MIGRATION),
  ).pipe(Layer.provide(client), Layer.orDie);
