import { Effect, Layer, Option } from "effect";
import { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
import { publicArea, signedInArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createJobRunner, noWake, readyJobs } from "../../src/server/app/jobs.ts";
import { meRoutes } from "../../src/server/app/routes/me.ts";
import { orderLinkRoutes } from "../../src/server/app/routes/order-links.ts";
import { orderRoutes } from "../../src/server/app/routes/orders.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import type { JobWake } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { StripeNews } from "../../src/server/business/orders/internal/stripe-news.ts";
import { STRIPE_VERSION } from "../../src/server/business/orders/internal/stripe.ts";
import { readPaidInJob } from "../../src/server/business/orders/ready.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { createFakeResend } from "../../src/server/e2e/fake-resend.ts";
import { createFakeStripe } from "../../src/server/e2e/fake-stripe.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { withEnv, runOnce } from "./jobs.ts";
import { emailThrough, type Send } from "./mails.ts";
import { memoryShop } from "./memory-shop.ts";
import { requestsTo } from "./requests.ts";
import { memoryServices, testApp } from "./server.ts";
import { buyResult, ready, resultPages, shopJobs } from "./shop-products.ts";

const shopRoutes = (signIn: AppDependencies["signIn"]) =>
  new Hono<AppEnv>().route("/v1/me", signedInArea(signIn).route("/", meRoutes)).route(
    "/public",
    publicArea(signIn)
      .post("/results", serveJson(ready.buyResult, { respond: (c, sold) => c.json(sold, 201) }))
      .post("/posters", serveJson(ready.buyPoster, { respond: (c, sold) => c.json(sold, 201) }))
      .get(
        "/result",
        serve(ready.readResult, {
          query: { id: String },
          respond: (c, result) => c.json(result, 200),
        }),
      )
      .route("/orders", orderRoutes)
      .route("/orders/links", orderLinkRoutes),
  );

export const STRIPE_ENV = {
  STRIPE_API: "https://api.stripe.test",
  STRIPE_SECRET_KEY: "rk_test_only-for-tests",
  STRIPE_WEBHOOK_SECRET: "whsec_only-for-tests",
};

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface ShopParts {
  // Of one database, so that an order starts its job there.
  readonly stores: Layer.Layer<OrderStore | JobStore>;
  // The names of the events of an order, oldest first.
  readonly events?: (id: PublicId) => Promise<ReadonlyArray<string>>;
  // Can lose or hold an answer of Stripe.
  readonly between?: (fetcher: Fetcher) => Fetcher;
  // The store of the gate for the keys.
  readonly keys: Layer.Layer<IdempotencyStore>;
  readonly botCheck?: AppDependencies["botCheck"];
  // False for an app where nobody signs in.
  readonly hasSignIn?: boolean;
  readonly tracing?: AppDependencies["tracing"];
  // Takes the place of Resend.
  readonly sendMail?: Send;
}

interface Bought {
  readonly thing?: "results" | "posters";
  readonly headers?: Readonly<Record<string, string>>;
}

export const openShop = ({
  stores,
  events,
  between = (fetcher) => fetcher,
  keys,
  botCheck = null,
  hasSignIn = true,
  tracing = null,
  sendMail,
}: ShopParts) => {
  const stripe = createFakeStripe({
    secretKey: STRIPE_ENV.STRIPE_SECRET_KEY,
    webhookSecret: STRIPE_ENV.STRIPE_WEBHOOK_SECRET,
    version: STRIPE_VERSION,
  });

  const resend = createFakeResend();

  const payments = stripePayments(between(stripe.fetcher));

  const { dependencies: all, idp } = testApp();
  const dependencies = hasSignIn ? all : { ...all, signIn: null };
  const services = Layer.mergeAll(memoryServices()(), stores, keys);

  const app = createShell(
    { ...dependencies, services: () => services, payments, botCheck, tracing },
    shopRoutes(dependencies.signIn),
    resultPages,
  );

  const runner = createJobRunner(
    {
      services: () => services,
      email: () => emailThrough(sendMail ?? resend.send),
      payments,
      tracing,
    },
    [...readyJobs, ...shopJobs],
  );

  const askStripe = <A, E>(use: (news: StripeNews["Service"]) => Effect.Effect<A, E, JobWake>) =>
    withEnv(
      (env) =>
        Effect.runPromise(
          Effect.provide(
            StripeNews.use(use),
            Layer.merge(payments.layer(env).pipe(Layer.provide(stores)), noWake),
          ),
        ),
      STRIPE_ENV,
    );

  // As the first step of a job gets what was paid for.
  const outcomeInJob = (id: string) =>
    withEnv(
      (env) =>
        Effect.runPromise(
          readPaidInJob(buyResult.action, PublicId.make(id)).pipe(
            Effect.match({ onSuccess: () => "made", onFailure: ({ outcome }) => outcome }),
            Effect.provide(payments.layer(env).pipe(Layer.provide(stores))),
          ),
        ),
      STRIPE_ENV,
    );

  const { send: sendTo, signedIn } = requestsTo(app, idp);
  const send: typeof sendTo = (path, sent) => sendTo(path, { env: STRIPE_ENV, ...sent });

  const post = (
    body: string,
    headers: Readonly<Record<string, string>>,
    env: Partial<HostEnv> = STRIPE_ENV,
  ) => send("/api/stripe/webhook", { method: "POST", form: body, headers, env });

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
    resendLinks: (email: string) =>
      send("/api/public/orders/links", {
        method: "POST",
        json: { email },
        headers: { "idempotency-key": crypto.randomUUID() },
      }),
    mailsTo: (address: string) =>
      resend.mails.flatMap(({ mail }) => (mail.to[0] === address ? [mail.text] : [])),
    runJobs: () => runOnce(runner, STRIPE_ENV),
    post,
    find: (id: string) =>
      Effect.runPromise(
        Effect.provide(
          OrderStore.use((store) => store.find(PublicId.make(id))),
          stores,
        ),
      ),
    // Takes the job that is due, as a runner that is never heard of again.
    dieInStep: (name: string, now: number) =>
      Effect.runPromise(
        JobStore.use((store) =>
          store.claim({ names: [name], fitsMs: 60_000, maxRunning: 1_000, now, anyDueBefore: 0 }),
        ).pipe(Effect.map(Option.isSome), Effect.provide(stores)),
      ),
    // The status of the job that makes what was paid for.
    jobOf: async (id: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const order = Option.getOrThrow(
            yield* OrderStore.use((store) => store.find(PublicId.make(id))),
          );

          const found = yield* JobStore.use((store) =>
            store.find(order.jobId ?? PublicId.make(id)),
          );

          return Option.getOrThrow(found).status;
        }).pipe(Effect.provide(stores)),
      ),
    eventsOf: async (id: string) => events?.(PublicId.make(id)),
    // As Stripe tells the app that something happened.
    tell: async (...news: Parameters<typeof stripe.event>) => {
      const { body, signature } = await stripe.event(...news);

      return post(body, { "stripe-signature": signature });
    },
    // How many mails link to the page of this order.
    mailsFor: (id: string) =>
      resend.mails.filter(({ mail }) => mail.text.includes(`/r?id=${id}`)).length,
    readOrder: (id: string) => send(`/api/public/orders?id=${id}`),
    openPage: (id: string, language: string) =>
      send(`/r?id=${id}`, { headers: { "accept-language": language } }),
    openGuidePage: (id: string) => send(`/t?id=${id}`),
    readResult: (id: string) => send(`/api/public/result?id=${id}`),
    sync: (id: string) => askStripe((news) => news.sync({ kind: "checkout-session", id })),
    outcomeInJob,
    catchUp: (part: Parameters<StripeNews["Service"]["catchUp"]>[0]) =>
      askStripe((news) => news.catchUp(part, crypto.randomUUID())),
  };
};

// A new shop with nothing in it.
export const newShop = (parts: Partial<ShopParts> = {}) =>
  openShop({ stores: memoryShop(), keys: memoryIdempotencyStore(), ...parts });
