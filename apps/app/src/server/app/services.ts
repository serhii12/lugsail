import type { Layer } from "effect";

import type { Auth } from "../business/auth/auth.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { MemberStore } from "../business/members/members.ts";
import type { Orders } from "../business/orders/orders.ts";
import type { Payments } from "../business/payments/payments.ts";
import type { TenantStore } from "../business/tenants/tenants.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";

export type Services =
  | Auth
  | DatabaseProbe
  | IdempotencyStore
  | MemberStore
  | Orders
  | Payments
  | TenantStore;

export type ServicesFactory = (env: Env) => Layer.Layer<Services>;
