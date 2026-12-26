import type { Layer } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import type { Auth } from "../business/auth/auth.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { MemberStore } from "../business/members/members.ts";
import type { TenantStore } from "../business/tenants/tenants.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";

export type Services = Auth | DatabaseProbe | IdempotencyStore | MemberStore | TenantStore;

export type ServicesFactory = (env: HostEnv) => Layer.Layer<Services>;
