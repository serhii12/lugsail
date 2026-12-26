import type { Layer } from "effect";

import type { Auth } from "../business/auth/auth.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";

export type Services = Auth | DatabaseProbe | IdempotencyStore;

export type ServicesFactory = (env: Env) => Layer.Layer<Services>;
