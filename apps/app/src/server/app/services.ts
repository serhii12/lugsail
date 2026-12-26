import type { Layer } from "effect";

import type { Auth } from "../business/auth/auth.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { JobWake } from "../business/jobs/jobs.ts";
import type { JobStore } from "../business/jobs/store.ts";
import type { MemberStore } from "../business/members/members.ts";
import type { TenantStore } from "../business/tenants/tenants.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";

// What an entry of the Worker gives. The shell adds the rest.
export type AppServices =
  | Auth
  | DatabaseProbe
  | IdempotencyStore
  | JobStore
  | MemberStore
  | TenantStore;

export type Services = AppServices | JobWake;

export type ServicesFactory = (env: Env) => Layer.Layer<AppServices>;
