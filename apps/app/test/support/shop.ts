import { Effect, Layer, Schema } from "effect";
import { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createJobRunner, noWake, readyJobs } from "../../src/server/app/jobs.ts";
import { pagesAt, showPage } from "../../src/server/app/pages.ts";
import { orderRoutes } from "../../src/server/app/routes/orders.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { Email, EmailAddress, mailSteps } from "../../src/server/business/email/email.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { implementJob, job, StepFailed } from "../../src/server/business/jobs/jobs.ts";
import type { JobStore } from "../../src/server/business/jobs/store.ts";
import { STRIPE_VERSION } from "../../src/server/business/orders/internal/stripe.ts";
import { Orders, OrderStore } from "../../src/server/business/orders/orders.ts";
import { PaidOrder, Sold } from "../../src/server/business/payments/payments.ts";
import { createFakeResend } from "../../src/server/e2e/fake-resend.ts";
import { createFakeStripe } from "../../src/server/e2e/fake-stripe.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { withEnv, runOnce } from "./jobs.ts";
import { emailThrough, reportReady, type Send } from "./mails.ts";
import { requestsTo } from "./requests.ts";
import { memoryServices, testApp } from "./server.ts";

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

const makeResult = job({
  name: "make_result",
  does: "Make the full result and send its link.",
  input: PaidOrder,
  steps: {
    make: { output: Schema.Struct({ text: Text, email: EmailAddress }), timeoutMs: 5_000 },
    ...mailSteps,
  },
});

// What was paid for is there already, so the job only sends its link.
const sendPoster = job({
  name: "send_poster",
  does: "Send the link of a poster.",
  input: PaidOrder,
  steps: mailSteps,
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
    input: Schema.Struct({ text: Schema.optionalKey(Text) }),
    price: {
      amount: 100,
      currency: "eur",
      title: "Poster",
      page,
      backTo: "/posters?all=1",
      makes: sendPoster,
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
  implementJob(sendPoster, {
    write_mail: ({ input: { orderId } }) =>
      Effect.gen(function* () {
        const { email } = yield* Orders.use((orders) =>
          orders.readPaid(actions.buyPoster, orderId),
        ).pipe(Effect.mapError(({ code }) => new StepFailed({ outcome: "give-up", code })));

        const mail = {
          to: EmailAddress.make(email ?? ""),
          values: { name: "Poster" },
          path: page(orderId),
        };

        return yield* Email.use((mails) => mails.write(reportReady, mail));
      }),
    send_mail: ({ made, key }) =>
      Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
  }),
];

// Without JSX, because the text of a page is no concern here.
const resultPages = pagesAt("/r").get(
  "/",
  serve(ready.readResult, {
    query: { id: String },
    respond: (c, { text }) =>
      showPage(c, {
        name: "result",
        language: "en",
        draw: () => ({ title: text, description: text, content: text }),
      }),
  }),
);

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

  const { dependencies, idp } = testApp();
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
    readResult: (id: string) => send(`/api/public/result?id=${id}`),
    sync: (id: string) =>
      withEnv(
        (env) =>
          Effect.runPromise(
            Effect.provide(
              Orders.use((service) => service.sync({ kind: "checkout-session", id })),
              Layer.merge(payments.layer(env).pipe(Layer.provide(stores)), noWake),
            ),
          ),
        STRIPE_ENV,
      ),
  };
};
