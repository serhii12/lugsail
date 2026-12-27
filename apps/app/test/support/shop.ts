import { Effect, Layer, Redacted, Schema } from "effect";
import { Hono } from "hono";

import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { orderRoutes } from "../../src/server/app/routes/orders.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { ordersLayer } from "../../src/server/business/orders/internal/service.ts";
import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import { STRIPE_VERSION } from "../../src/server/business/orders/internal/stripe.ts";
import { Orders, type OrderStore } from "../../src/server/business/orders/orders.ts";
import { Sold } from "../../src/server/business/payments/payments.ts";
import { createFakeStripe } from "../../src/server/e2e/fake-stripe.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { requestsTo } from "./requests.ts";
import { APP_ORIGIN, memoryServices, testApp } from "./server.ts";

const Text = Schema.String.check(Schema.isMaxLength(20));

const sale = {
  allowed: "anyone",
  once: true,
  costs: true,
  input: Schema.Struct({ text: Text, size: Schema.optionalKey(Schema.Int) }),
  output: Sold,
  refuses: [],
} as const;

const page = (id: PublicId) => `/r?id=${id}`;

const actions = {
  buyResult: action({
    ...sale,
    name: "buy_result",
    does: "Buy the full result.",
    price: { amount: 1200, currency: "usd", title: "Full result", page, backTo: "/" },
  }),
  buyPoster: action({
    ...sale,
    name: "buy_poster",
    does: "Buy a poster.",
    price: { amount: 100, currency: "eur", title: "Poster", page, backTo: "/posters?all=1" },
  }),
  readResult: action({
    name: "read_full_result",
    does: "Read the full result.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ text: Text, email: Schema.NullOr(Schema.String) }),
    refuses: ["not-found", "not-paid"],
  }),
};

const ready = implement(actions, {
  readResult: (_call, { id }) =>
    Orders.use((orders) => orders.readPaid(actions.buyResult, id)).pipe(
      Effect.map(({ input, email }) => ({ text: input.text, email })),
    ),
});

export const { buyResult } = ready;

const shopRoutes = (signIn: AppDependencies["signIn"]) =>
  new Hono<AppEnv>().route(
    "/public",
    publicArea(signIn)
      .post("/results", serveJson(buyResult, { respond: (c, sold) => c.json(sold, 201) }))
      .post("/posters", serveJson(ready.buyPoster, { respond: (c, sold) => c.json(sold, 201) }))
      .get(
        "/result",
        serve(ready.readResult, {
          query: { id: String },
          respond: (c, result) => c.json(result, 200),
        }),
      )
      .route("/orders", orderRoutes),
  );

const SECRET_KEY = "rk_test_only-for-tests";

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface ShopParts {
  readonly orders: Layer.Layer<OrderStore>;
  // Can lose or hold an answer of Stripe.
  readonly between?: (fetcher: Fetcher) => Fetcher;
  // The store of the gate for the keys.
  readonly keys: Layer.Layer<IdempotencyStore>;
  readonly botCheck?: AppDependencies["botCheck"];
  // False for an app where nobody signs in.
  readonly hasSignIn?: boolean;
}

interface Bought {
  readonly thing?: "results" | "posters";
  readonly headers?: Readonly<Record<string, string>>;
}

export const openShop = ({
  orders,
  between = (fetcher) => fetcher,
  keys,
  botCheck = null,
  hasSignIn = true,
}: ShopParts) => {
  const stripe = createFakeStripe(SECRET_KEY, STRIPE_VERSION);

  const payments = ordersLayer({
    secretKey: Redacted.make(SECRET_KEY),
    api: "https://api.stripe.test",
    origin: APP_ORIGIN,
    fetcher: between(stripe.fetcher),
  }).pipe(Layer.provide(orders));

  const { dependencies: all, idp } = testApp();
  const dependencies = hasSignIn ? all : { ...all, signIn: null };
  const services = Layer.mergeAll(memoryServices()(), payments, keys);

  const app = createShell(
    { ...dependencies, services: () => services, botCheck },
    shopRoutes(dependencies.signIn),
  );

  const { send, signedIn } = requestsTo(app, idp);

  const buy = (
    key: string = crypto.randomUUID(),
    json: Readonly<Record<string, string | number>> = { text: "hello" },
    { thing = "results", headers = {} }: Bought = {},
  ) =>
    send(`/api/public/${thing}`, {
      method: "POST",
      json,
      headers: { ...headers, "idempotency-key": key, "x-pay-with": "checkout" },
    });

  return {
    app,
    send,
    stripe,
    signedIn,
    buy,
    readOrder: (id: string) => send(`/api/public/orders?id=${id}`),
    readResult: (id: string) => send(`/api/public/result?id=${id}`),
    sync: (id: string) =>
      Effect.runPromise(
        Effect.provide(
          Orders.use((service) => service.sync({ kind: "checkout-session", id })),
          payments,
        ),
      ),
  };
};

// A new shop with nothing in it.
export const memoryShop = (parts: Partial<ShopParts> = {}) =>
  openShop({ orders: memoryOrderStore(), keys: memoryIdempotencyStore(), ...parts });
