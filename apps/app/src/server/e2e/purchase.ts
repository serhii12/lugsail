import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { html } from "hono/html";

import { publicArea } from "../app/areas.ts";
import { serve, serveJson } from "../app/door.ts";
import type { AppEnv } from "../app/env.ts";
import { action, implement } from "../business/action/action.ts";
import { Email, email, EmailAddress, mailSteps } from "../business/email/email.ts";
import { implementJob, job, StepFailed } from "../business/jobs/jobs.ts";
import { Orders } from "../business/orders/orders.ts";
import { PaidOrder, Sold } from "../business/payments/payments.ts";
import { PublicId } from "../foundation/ids.ts";
import type { createFakeStripe } from "./fake-stripe.ts";

// A print for 5 USD, from the button to the finished thing, for the browser tests.
const Name = Schema.String.check(Schema.isMaxLength(40));

const orderPage = (id: PublicId) => `/__e2e/order?id=${id}`;

const makePrint = job({
  name: "make_local_print",
  does: "Make a print that was paid for, keep it and send its link.",
  input: PaidOrder,
  steps: {
    press: { output: Schema.Struct({ email: EmailAddress }), timeoutMs: 5_000 },
    ...mailSteps,
  },
});

const actions = {
  buyPrint: action({
    name: "buy_local_print",
    does: "Buy a print with a name on it.",
    allowed: "anyone",
    once: true,
    costs: true,
    price: {
      amount: 500,
      currency: "usd",
      title: "Print",
      page: orderPage,
      backTo: "/__e2e/shop",
      makes: makePrint,
    },
    input: Schema.Struct({ name: Name }),
    output: Sold,
    refuses: [],
  }),
  readPrint: action({
    name: "read_local_print",
    does: "Read a print that was paid for, or that it is still being made.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ text: Schema.NullOr(Schema.String) }),
    refuses: ["not-found", "not-paid"],
  }),
};

const printReady = email({
  name: "print_ready",
  does: "Tell a buyer that the print is there.",
  values: ["name"],
  subject: "home.title",
  paragraphs: ["home.signedInAs"],
  link: "landing.openApp",
});

// One server runs in the local modes, so its memory will do.
const prints = new Map<PublicId, string>();

const { buyPrint, readPrint } = implement(actions, {
  readPrint: (_call, { id }) =>
    Orders.use((orders) => orders.readPaid(actions.buyPrint, id)).pipe(
      Effect.map(() => ({ text: prints.get(id) ?? null })),
    ),
});

const paid = (id: PublicId) =>
  Orders.use((orders) => orders.readPaid(actions.buyPrint, id)).pipe(
    Effect.mapError(({ code }) => new StepFailed({ outcome: "give-up", code })),
  );

export const localPrint = implementJob(makePrint, {
  press: ({ input: { orderId } }) =>
    Effect.gen(function* () {
      const { input, email: to } = yield* paid(orderId);

      // Slow enough for the page to say so.
      yield* Effect.sleep("2 seconds");
      prints.set(orderId, `Print for ${input.name}`);

      return { email: EmailAddress.make(to ?? "") };
    }),
  write_mail: ({ input: { orderId }, made }) =>
    Email.use((mails) =>
      mails.write(printReady, {
        to: made("press").email,
        values: { name: "Print" },
        path: orderPage(orderId),
      }),
    ),
  send_mail: ({ made, key }) =>
    Email.use((mails) => mails.send(made("write_mail"), key)).pipe(Effect.as(null)),
});

export const printApi = new Hono<AppEnv>().route(
  "/public",
  publicArea(null)
    .post("/prints", serveJson(buyPrint, { respond: (c, sold) => c.json(sold, 201) }))
    .get(
      "/prints",
      serve(readPrint, { query: { id: String }, respond: (c, print) => c.json(print, 200) }),
    ),
);

const SHOP_SCRIPT = `
document.querySelector("button").addEventListener("click", async () => {
  const response = await fetch("/__e2e/api/public/prints", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
      "x-pay-with": "checkout",
    },
    body: JSON.stringify({ name: "Ana" }),
  });
  location.href = (await response.json()).payment.payAt;
});`;

const ORDER_SCRIPT = `
const id = new URLSearchParams(location.search).get("id");
const read = async (path) => (await fetch(path + "?id=" + id)).json();
const textNow = async () => {
  const { status } = await read("/api/public/orders");
  if (status !== "paid") return "Not paid yet";
  return (await read("/__e2e/api/public/prints")).text ?? "Being made";
};
for (let text = ""; !text.startsWith("Print for"); ) {
  text = await textNow();
  document.querySelector("h1").textContent = text;
  await new Promise((resolve) => setTimeout(resolve, 300));
}`;

type Told = (news: { readonly body: string; readonly signature: string }) => Promise<Response>;

// The pages of the shop, and the one of Stripe where nobody pays with real money. `tell` hands an event
// to the webhook of the app.
export const purchasePages = (stripe: ReturnType<typeof createFakeStripe>, tell: Told) =>
  new Hono()
    .get("/shop", (c) =>
      c.html(
        html`<!doctype html>
          <title>Shop</title>
          <button>Buy a print</button>
          <script type="module" src="/__e2e/shop.js"></script>`,
      ),
    )
    .get("/shop.js", (c) => c.body(SHOP_SCRIPT, 200, { "content-type": "text/javascript" }))
    .get("/order", (c) =>
      c.html(
        html`<!doctype html>
          <title>Order</title>
          <h1></h1>
          <script type="module" src="/__e2e/order.js"></script>`,
      ),
    )
    .get("/order.js", (c) => c.body(ORDER_SCRIPT, 200, { "content-type": "text/javascript" }))
    .get("/stripe/pay/:session", (c) =>
      c.html(
        html`<!doctype html>
          <title>Checkout with play money</title>
          <form method="post"><button>Pay</button></form>`,
      ),
    )
    .post("/stripe/pay/:session", async (c) => {
      const session = stripe.pay(new URL(c.req.path, c.req.url).href);
      // Stripe also waits for this answer before it sends the buyer back.
      const { status } = await tell(await stripe.event("checkout.session.completed", session));

      return status === 200
        ? c.redirect(session.success_url, 303)
        : c.text(`The webhook answered ${status}`, 502);
    });
