import type { Layer } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import type { Auth } from "../business/auth/auth.ts";
import type { Email } from "../business/email/email.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { JobWake } from "../business/jobs/jobs.ts";
import type { JobStore } from "../business/jobs/store.ts";
import type { MemberStore } from "../business/members/members.ts";
import type { Orders } from "../business/orders/orders.ts";
import type { Payments } from "../business/payments/payments.ts";
import type { TenantStore } from "../business/tenants/tenants.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";

// What the database gives. The host gives the rest.
export type AppServices =
  | Auth
  | DatabaseProbe
  | IdempotencyStore
  | JobStore
  | MemberStore
  | Orders
  | Payments
  | TenantStore;

export type Services = AppServices | Email | JobWake;

export type ServicesFactory = (env: HostEnv) => Layer.Layer<AppServices>;

export type EmailFactory = (env: HostEnv) => Layer.Layer<Email>;
