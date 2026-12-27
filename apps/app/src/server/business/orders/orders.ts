// Orders: what was sold for a price, and whether Stripe says that it is paid.
import { Context, type Effect, type Option, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import { type Action, action, noInput, type Refused } from "../action/action.ts";
import { email, EmailAddress, mailSteps, Written } from "../email/email.ts";
import { job, type JobWake } from "../jobs/jobs.ts";
import type { Price } from "../payments/payments.ts";
import { StripePointer } from "./internal/stripe-news.ts";

// open: not paid. paid: the buyer may open it. expired: closed, and never paid. refunded and disputed:
// closed, and may open again.
export const OrderStatus = Schema.Literals(["open", "paid", "expired", "refunded", "disputed"]);

export type OrderStatus = typeof OrderStatus.Type;

// Every move there is. The database refuses any other, so a change here needs a migration.
export const ORDER_MOVES: Readonly<Record<OrderStatus, ReadonlyArray<OrderStatus>>> = {
  open: ["paid", "expired", "refunded", "disputed"],
  paid: ["refunded", "disputed"],
  expired: [],
  refunded: ["paid", "disputed"],
  disputed: ["paid", "refunded"],
};

interface OrderRule {
  // What `readPaid` gives: what was ordered, or this refusal.
  readonly reader: "input" | "not-paid" | "order-closed";
  // Whether the job that makes what was paid for goes on, or is on hold. An order that was never paid has
  // started none.
  readonly job: "runs" | "waits";
}

// What each status means. Input that was erased is not found, whatever the status.
export const ORDER_RULES: Readonly<Record<OrderStatus, OrderRule>> = {
  open: { reader: "not-paid", job: "waits" },
  paid: { reader: "input", job: "runs" },
  expired: { reader: "order-closed", job: "waits" },
  refunded: { reader: "order-closed", job: "waits" },
  disputed: { reader: "order-closed", job: "waits" },
};

// What anyone with the ID may see. `amount` is in the smallest unit of the currency.
export const Order = Schema.Struct({
  id: PublicId,
  status: OrderStatus,
  amount: Schema.Int,
  currency: Schema.String,
  // The one that makes what was paid for, for read_job. Null until the order is paid.
  job: Schema.NullOr(PublicId),
});

export type Order = typeof Order.Type;

export const actions = {
  readOrder: action({
    name: "read_order",
    does: "Show whether an order is paid.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Order,
    refuses: ["not-found"],
  }),
  // Always the same answer. One mail a day for an address, with only the paid orders of that address.
  resendLinks: action({
    name: "resend_links",
    does: "Mail the links of paid orders to the address used at Checkout.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({ email: EmailAddress }),
    output: Schema.Null,
    refuses: [],
  }),
};

export const emails = {
  orderLinks: email({
    name: "order_links",
    does: "Give a buyer the links to what they bought.",
    values: [],
    subject: "orderLinks.subject",
    paragraphs: ["orderLinks.found"],
    link: "orderLinks.open",
  }),
};

// What an app that sells nothing declares too, and never uses. So the deploy check asks nothing for them.
export const ONLY_FOR_SALES: ReadonlySet<string> = new Set([
  actions.resendLinks.name,
  emails.orderLinks.name,
]);

export const jobs = {
  syncStripe: job({
    name: "sync_stripe",
    does: "Ask Stripe about one order and save what it says.",
    input: StripePointer,
    steps: { ask_stripe: { output: Schema.Null, timeoutMs: 15_000 } },
  }),
  sendOrderLinks: job({
    name: "send_order_links",
    does: "Mail an address the links of what it paid for, when there is something.",
    input: Schema.Struct({ email: EmailAddress }),
    // Null when nothing was paid with the address, and then nothing is sent.
    steps: {
      write_mail: { ...mailSteps.write_mail, output: Schema.NullOr(Written) },
      send_mail: mailSteps.send_mail,
    },
  }),
  repairOrders: job({
    name: "repair_orders",
    does: "Look again at open orders, refunds and disputes, in case a webhook never came.",
    input: noInput,
    steps: {
      open_orders: { output: Schema.Null, timeoutMs: 10_000 },
      refunds: { output: Schema.Null, timeoutMs: 20_000 },
      disputes: { output: Schema.Null, timeoutMs: 20_000 },
    },
    everyMinutes: 60,
  }),
};

type Priced = Action & { readonly price: Price };

// What Stripe sent to the webhook, untouched, because the signature covers each byte.
interface Delivery {
  readonly body: Uint8Array;
  // The Stripe-Signature header.
  readonly signature: string;
}

export interface WayToPay {
  readonly isOpen: boolean;
  // Null when nobody can pay there now, or when it is not the time to ask Stripe.
  readonly payAt: string | null;
}

export interface OrdersContract {
  // While the order is open, asks Stripe first, at most once in five seconds. When Stripe does not
  // answer, gives the order as it is saved.
  readonly read: (id: PublicId) => Effect.Effect<Option.Option<Order>, never, JobWake>;
  // What was ordered, only while the order is paid. Nothing else gives the input back, so make and show
  // what was paid for from here. `email` is what the buyer gave to Stripe. An order whose input was
  // erased is not found. order-closed: refunded, disputed or never paid in time.
  readonly readPaid: <A extends Priced>(
    sold: A,
    id: PublicId,
  ) => Effect.Effect<
    { readonly input: A["input"]["Type"]; readonly email: string | null },
    Refused<"not-found" | "not-paid" | "order-closed">
  >;
  // For a page that `readPaid` refused with not-paid. Looks at Stripe again only when this request did not,
  // with the same limit as `read`. When the order is not open any more, the refusal is out of date.
  readonly wayToPay: (id: PublicId) => Effect.Effect<WayToPay, never, JobWake>;
  // Saves that Stripe has news, so that a job asks about it. False when Stripe did not sign it.
  readonly hear: (delivery: Delivery) => Effect.Effect<boolean, never, JobWake>;
}

export class Orders extends Context.Service<Orders, OrdersContract>()("Orders") {}
