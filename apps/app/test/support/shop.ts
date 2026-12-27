import { Effect, Layer, Redacted, Schema } from "effect";
import { Hono } from "hono";

import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createJobRunner, noWake, readyJobs } from "../../src/server/app/jobs.ts";
import { orderRoutes } from "../../src/server/app/routes/orders.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { Email, EmailAddress, mailSteps } from "../../src/server/business/email/email.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { implementJob, job, StepFailed } from "../../src/server/business/jobs/jobs.ts";
import type { JobStore } from "../../src/server/business/jobs/store.ts";
import { ordersLayer } from "../../src/server/business/orders/internal/service.ts";
import { STRIPE_VERSION } from "../../src/server/business/orders/internal/stripe.ts";
import { Orders, type OrderStore } from "../../src/server/business/orders/orders.ts";
import { PaidOrder, Sold } from "../../src/server/business/payments/payments.ts";
import { createFakeResend } from "../../src/server/e2e/fake-resend.ts";
import { createFakeStripe } from "../../src/server/e2e/fake-stripe.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { runOnce } from "./jobs.ts";
import { emailThrough, reportReady } from "./mails.ts";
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

export const makeResult = job({
  name: "make_result",
  does: "Make the full result and send its link.",
  input: PaidOrder,
  steps: {
    make: { output: Schema.Struct({ text: Text, email: EmailAddress }), timeoutMs: 5_000 },
    ...mailSteps,
  },
});

const printPoster = job({
  name: "print_poster",
  does: "Print a poster.",
  input: PaidOrder,
  steps: { print: { output: Schema.Null, timeoutMs: 5_000 } },
});

const actions = {
  buyResult: action({
    ...sale,
    name: "buy_result",
    does: "Buy the full result.",
    price: {
      amount: 1200,
      currency: "usd",
      title: "Full result",
      page,
      backTo: "/",
      makes: makeResult,
    },
  }),
  buyPoster: action({
    ...sale,
    name: "buy_poster",
    does: "Buy a poster.",
    price: {
      amount: 100,
      currency: "eur",
      title: "Poster",
      page,
      backTo: "/posters?all=1",
      makes: printPoster,
    },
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

const shopJobs = [
  implementJob(makeResult, {
    make: ({ input: { orderId } }) =>
      Orders.use((orders) => orders.readPaid(actions.buyResult, orderId)).pipe(
        Effect.mapError(({ code }) => new StepFailed({ outcome: "give-up", code })),
        Effect.map(({ input, email }) => ({
          text: input.text,
          email: EmailAddress.make(email ?? ""),
        })),
      ),
    write_mail: ({ input: { orderId }, made }) => {
      const { text, email: to } = made("make");

      return Email.use((mails) =>
        mails.write(reportReady, { to, values: { name: text }, path: page(orderId) }),
      );
    },
    send_mail: ({ made, key }) =>
      Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
  }),
  implementJob(printPoster, { print: () => Effect.succeed(null) }),
];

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
  // Of one database, so that an order starts its job there.
  readonly stores: Layer.Layer<OrderStore | JobStore>;
  // Can lose or hold an answer of Stripe.
  readonly between?: (fetcher: Fetcher) => Fetcher;
  // The store of the gate for the keys.
  readonly keys: Layer.Layer<IdempotencyStore>;
  readonly botCheck?: AppDependencies["botCheck"];
}

interface Bought {
  readonly thing?: "results" | "posters";
  readonly headers?: Readonly<Record<string, string>>;
}

export const openShop = ({
  stores,
  between = (fetcher) => fetcher,
  keys,
  botCheck = null,
}: ShopParts) => {
  const stripe = createFakeStripe(SECRET_KEY, STRIPE_VERSION);
  const resend = createFakeResend();

  const payments = ordersLayer({
    secretKey: Redacted.make(SECRET_KEY),
    api: "https://api.stripe.test",
    origin: APP_ORIGIN,
    fetcher: between(stripe.fetcher),
  }).pipe(Layer.provide(stores));

  const { dependencies, idp } = testApp();
  const services = Layer.mergeAll(memoryServices()(), payments, stores, keys);

  const app = createShell(
    { ...dependencies, services: () => services, botCheck },
    shopRoutes(dependencies.signIn),
  );

  const runner = createJobRunner(
    { services: () => services, email: () => emailThrough(resend.send), tracing: null },
    [...readyJobs, ...shopJobs],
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
    stripe,
    signedIn,
    buy,
    runJobs: () => runOnce(runner),
    // How many mails link to the page of this order.
    mailsFor: (id: string) =>
      resend.mails.filter(({ mail }) => mail.text.includes(`/r?id=${id}`)).length,
    readOrder: (id: string) => send(`/api/public/orders?id=${id}`),
    readResult: (id: string) => send(`/api/public/result?id=${id}`),
    sync: (id: string) =>
      Effect.runPromise(
        Effect.provide(
          Orders.use((service) => service.sync({ kind: "checkout-session", id })),
          Layer.merge(payments, noWake),
        ),
      ),
  };
};
