// What the test shop sells, the jobs that make it and the pages that show it.
import { Effect, Schema } from "effect";
import { type Context, Hono } from "hono";

import { serve } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { pagesAt, showPage } from "../../src/server/app/pages.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { Email, EmailAddress, mailSteps } from "../../src/server/business/email/email.ts";
import { implementJob, job } from "../../src/server/business/jobs/jobs.ts";
import { Orders } from "../../src/server/business/orders/orders.ts";
import { readPaidInJob } from "../../src/server/business/orders/ready.ts";
import { PaidOrder, Sold } from "../../src/server/business/payments/payments.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { reportReady } from "./mails.ts";

const Text = Schema.String.check(Schema.isMaxLength(60));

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
  does: "Make what was paid for and send its link.",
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
    does: "Buy a ticket.",
    price: {
      amount: 1200,
      currency: "usd",
      title: "Ticket",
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
    does: "Read a ticket.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ text: Text, email: Schema.NullOr(Schema.String) }),
    refuses: ["not-found", "not-paid", "order-closed"],
  }),
  // As docs/build-an-app.md builds such a page: it reads the order first.
  showResult: action({
    name: "show_result_page",
    does: "Show a ticket.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ text: Text, email: Schema.NullOr(Schema.String) }),
    refuses: ["not-found", "not-paid", "order-closed"],
  }),
};

const readResult = (id: PublicId) =>
  Orders.use((orders) => orders.readPaid(actions.buyResult, id)).pipe(
    Effect.map(({ input, email }) => ({ text: input.text, email })),
  );

export const ready = implement(actions, {
  showResult: (_call, { id }) =>
    Orders.use((orders) => orders.read(id)).pipe(Effect.andThen(readResult(id))),
  readResult: (_call, { id }) => readResult(id),
});

export const { buyResult } = ready;

export const shopJobs = [
  implementJob(makeResult, {
    make: ({ input: { orderId } }) =>
      readPaidInJob(actions.buyResult, orderId).pipe(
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
        const { email } = yield* readPaidInJob(actions.buyPoster, orderId);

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

const show = (c: Context<AppEnv>, { text }: { readonly text: string }) =>
  showPage(c, {
    name: "result",
    language: "en",
    // Without JSX, because the text of a page is no concern here.
    draw: () => ({ title: text, description: text, content: text }),
  });

export const resultPages = new Hono<AppEnv>()
  .route(
    "/",
    pagesAt("/r").get("/", serve(ready.readResult, { query: { id: String }, respond: show })),
  )
  .route(
    "/",
    pagesAt("/t").get("/", serve(ready.showResult, { query: { id: String }, respond: show })),
  );
