import { Layer } from "effect";

import type { Services } from "../../src/server/app/services.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { d1SessionStore } from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/internal/stores/d1.ts";
import { d1Probe } from "../../src/server/foundation/d1.ts";

export const liveServices = (env: { readonly DB: D1Database }): Layer.Layer<Services> =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide(d1SessionStore(env.DB))),
    d1IdempotencyStore(env.DB),
    d1Probe(env.DB),
  );
