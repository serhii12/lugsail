import { Redacted } from "effect";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { ordersThroughStripe } from "../business/orders/live.ts";
import { Orders } from "../business/orders/orders.ts";
import type { AppEnv } from "./env.ts";
import { middleware } from "./middleware/known.ts";
import { runEffect } from "./run-effect.ts";
import type { PaymentsHost } from "./services.ts";

// More than the rest of the app takes, because an event holds the whole object.
const MAX_EVENT_BYTES = 256 * 1024;

// Stripe reads only the status, so no answer has a body or says what was wrong.
const webhookRoute = (): Hono<AppEnv> => {
  const webhook = new Hono<AppEnv>();

  webhook.post(
    "/webhook",
    middleware(bodyLimit({ maxSize: MAX_EVENT_BYTES, onError: (c) => c.body(null, 413) })),
    async (c) => {
      const body = new Uint8Array(await c.req.arrayBuffer());
      const signature = c.req.header("stripe-signature") ?? "";

      const isHeard = await runEffect(
        c,
        Orders.use((orders) => orders.hear({ body, signature })),
      );

      c.var.event.set("stripe_signed", isHeard);

      return c.body(null, isHeard ? 200 : 400);
    },
  );

  return webhook;
};

type Send = (url: string, init: RequestInit) => Promise<Response>;

// `send` takes the place of the network in the local modes and in tests.
export const stripePayments = (send: Send = (url, init) => fetch(url, init)): PaymentsHost => ({
  layer: (env) =>
    ordersThroughStripe({
      secretKey: Redacted.make(env.STRIPE_SECRET_KEY ?? ""),
      webhookSecret: Redacted.make(env.STRIPE_WEBHOOK_SECRET ?? ""),
      api: env.STRIPE_API ?? "",
      origin: env.APP_ORIGIN,
      fetcher: send,
    }),
  webhook: webhookRoute(),
});
