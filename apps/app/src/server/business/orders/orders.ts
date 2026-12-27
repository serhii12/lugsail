// Orders: what was sold for a price, and whether Stripe says that it is paid.
import { Context, Data, type Effect, type Option, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import { type Action, action, noInput, type Refused } from "../action/action.ts";
import { email, EmailAddress, mailSteps, Written } from "../email/email.ts";
import { job, type JobWake, type NewJob } from "../jobs/jobs.ts";
import type { OrderKeyReused, Price } from "../payments/payments.ts";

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

// Where Stripe says that something changed. Never what changed: that is always asked.
export const StripePointer = Schema.Struct({
  kind: Schema.Literals(["checkout-session", "payment-intent"]),
  id: Schema.String,
});

export type StripePointer = typeof StripePointer.Type;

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

// Stripe gave no answer, or says that it is busy. The same question may work later.
export class StripeUnreachable extends Data.TaggedError("StripeUnreachable") {}

export class PaymentsOff extends Data.TaggedError("PaymentsOff") {}

export interface OrdersContract {
  // While the order is open, asks Stripe first, at most once in five seconds. When Stripe does not
  // answer, gives the order as it is saved.
  readonly read: (id: PublicId) => Effect.Effect<Option.Option<Order>, never, JobWake>;
  // What was ordered, only while the order is paid. Nothing else gives the input back, so make and show
  // what was paid for from here. `email` is what the buyer gave to Stripe. An order whose input was
  // erased is not found.
  readonly readPaid: <A extends Priced>(
    sold: A,
    id: PublicId,
  ) => Effect.Effect<
    { readonly input: A["input"]["Type"]; readonly email: string | null },
    Refused<"not-found" | "not-paid">
  >;
  // Where the buyer can pay for an open order. Null when they cannot, or when Stripe does not answer.
  readonly payAt: (id: PublicId) => Effect.Effect<string | null, never, JobWake>;
  // Asks Stripe about the order behind the pointer, and saves what it says. Safe to repeat, in any
  // order and at once. Does nothing for what is not ours. second-payment: the buyer paid twice for this
  // order, and the owner has to pay one back. It says so once.
  readonly sync: (
    pointer: StripePointer,
  ) => Effect.Effect<"synced" | "second-payment", StripeUnreachable | PaymentsOff, JobWake>;
  // Saves that Stripe has news, so that a job asks about it. False when Stripe did not sign it.
  readonly hear: (delivery: Delivery) => Effect.Effect<boolean, never, JobWake>;
  // Starts a job for each order whose news may have got lost. `run` is the same for each try of one run.
  readonly catchUp: (
    part: "open-orders" | "refunds" | "disputes",
    run: string,
  ) => Effect.Effect<void, StripeUnreachable>;
}

export class Orders extends Context.Service<Orders, OrdersContract>()("Orders") {}

// An order as it is saved. The fields up to `currency` never change.
export const SavedOrder = Schema.Struct({
  id: PublicId,
  action: Schema.String,
  // JSON. {} when somebody erased what the buyer typed, and null for an action that takes no input.
  input: Schema.String,
  title: Schema.String,
  // The path where the buyer lands after paying.
  page: Schema.String,
  // The path where the buyer lands without paying.
  backTo: Schema.String,
  amount: Schema.Int,
  currency: Schema.String,
  status: OrderStatus,
  // Goes up by one each time that an answer of Stripe is saved, also when it changes nothing.
  version: Schema.Int,
  checkoutSessionId: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  // JSON of the job to start when it is paid, as it was on sale.
  makes: Schema.String,
  // Null until that job was started. It stays when the job itself is deleted.
  jobId: Schema.NullOr(PublicId),
});

export type SavedOrder = typeof SavedOrder.Type;

export interface NewOrder extends Pick<
  SavedOrder,
  "id" | "action" | "input" | "title" | "page" | "backTo" | "amount" | "currency" | "makes"
> {
  readonly requestKey: string;
}

export interface Move {
  readonly status: Exclude<OrderStatus, "open">;
  // The PaymentIntent, null only for an order that expired. The first one stays.
  readonly paymentId: string | null;
  // Saved with the first payment only, so that one that was erased does not come back.
  readonly email: string | null;
  // Starts in the same step. The database takes no paid order that never started one.
  readonly job: NewJob | null;
}

// Where orders are kept. Each method is one atomic step, and `now` is in Unix milliseconds.
export interface OrderStoreContract {
  // Makes one order for each request key, for good. Gives the first one when the action and the input are
  // the same.
  readonly open: (order: NewOrder, now: number) => Effect.Effect<SavedOrder, OrderKeyReused>;
  readonly find: (id: PublicId) => Effect.Effect<Option.Option<SavedOrder>>;
  readonly findBySession: (checkoutSessionId: string) => Effect.Effect<Option.Option<SavedOrder>>;
  readonly findByPayment: (paymentId: string) => Effect.Effect<Option.Option<SavedOrder>>;
  // Ties the order to its one Checkout session. The first session stays, and the answer is its ID.
  readonly attach: (id: PublicId, checkoutSessionId: string) => Effect.Effect<string>;
  // True when it is time to ask Stripe about an open order again. Of two calls at once, one gets true.
  readonly takeTurn: (id: PublicId, now: number) => Effect.Effect<boolean>;
  // Moves the order and writes the event. Does nothing and gives false when another answer of Stripe
  // was saved since the order was read, because this one may be older.
  readonly move: (
    read: Pick<SavedOrder, "id" | "version">,
    move: Move,
    now: number,
  ) => Effect.Effect<boolean>;
  // Saves that Stripe was asked and nothing changed, so that no older answer lands after this one.
  // Writes no event, and gives false when `move` would.
  readonly confirm: (read: Pick<SavedOrder, "id" | "version">) => Effect.Effect<boolean>;
  // Writes the event for a payment that the order does not hold. True only the first time.
  readonly noteSecondPayment: (id: PublicId, paymentId: string) => Effect.Effect<boolean>;
  // Adds the job only when something is paid with this address, and does not say whether. The address is
  // in small letters, here and below.
  readonly startLinks: (address: string, job: NewJob) => Effect.Effect<void>;
  // The pages of the paid orders of an address, newest first, at most 50.
  readonly paidPages: (address: string) => Effect.Effect<ReadonlyArray<string>>;
  // Adds the jobs whose cause is new.
  readonly startJobs: (jobs: ReadonlyArray<NewJob>) => Effect.Effect<void>;
  // The sessions of open orders from before this time, those that wait longest for an answer first. At
  // most a hundred, and the next call gives others.
  readonly takeUnsettled: (
    openedBefore: number,
    now: number,
  ) => Effect.Effect<ReadonlyArray<string>>;
  // Removes the orders from before this time that never got a session. At least a day ago.
  readonly purge: (openedBefore: number) => Effect.Effect<void>;
}

export const MAX_UNSETTLED = 100;

export const MAX_LINKS = 50;

export const TURN_MS = 5_000;

export class OrderStore extends Context.Service<OrderStore, OrderStoreContract>()("OrderStore") {}
