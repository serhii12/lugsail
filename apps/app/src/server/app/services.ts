import { Layer } from "effect";
import type { Hono } from "hono";

import type { HostEnv } from "../../../hosting/host.ts";
import type { Auth } from "../business/auth/auth.ts";
import { type Email, emailLayer } from "../business/email/email.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { JobWake } from "../business/jobs/jobs.ts";
import type { JobStore } from "../business/jobs/store.ts";
import type { MemberStore } from "../business/members/members.ts";
import type { Orders } from "../business/orders/orders.ts";
import { ordersWithoutPayments, type StripeNews } from "../business/orders/ready.ts";
import type { OrderStore } from "../business/orders/store.ts";
import type { Payments } from "../business/payments/payments.ts";
import type { TenantStore } from "../business/tenants/tenants.ts";
import type { DatabaseProbe } from "../foundation/database-probe.ts";
import type { AppEnv } from "./env.ts";

// What the database gives. The host gives the rest.
export type AppServices =
  | Auth
  | DatabaseProbe
  | IdempotencyStore
  | JobStore
  | MemberStore
  | OrderStore
  | TenantStore;

export type Services = AppServices | Email | JobWake | Orders | Payments | StripeNews;

export type ServicesFactory = (env: HostEnv) => Layer.Layer<AppServices>;

export type EmailFactory = (env: HostEnv) => Layer.Layer<Email>;

// What an app that sells something needs of Stripe.
export interface PaymentsHost {
  readonly layer: (env: HostEnv) => Layer.Layer<Orders | Payments | StripeNews, never, OrderStore>;
  // Holds the route for the news of Stripe. It is mounted at /api/stripe.
  readonly webhook: Hono<AppEnv>;
}

export interface HostParts {
  // Null for an app that sends no mail.
  readonly email: EmailFactory | null;
  // Null for an app that sells nothing.
  readonly payments: PaymentsHost | null;
}

// Everything that a request or a job may ask for.
export const allServices = <R>(
  env: HostEnv,
  database: Layer.Layer<R | OrderStore>,
  { email, payments }: HostParts,
) =>
  Layer.merge(
    (payments === null ? ordersWithoutPayments : payments.layer(env)).pipe(
      Layer.provideMerge(database),
    ),
    email === null ? emailLayer(null) : email(env),
  );
