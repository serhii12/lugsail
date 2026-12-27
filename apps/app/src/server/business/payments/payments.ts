// Payments: what an action costs, and the one question that the gate asks before it sells.
import { Context, Data, type Effect, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import type { Job, JobWake } from "../jobs/jobs.ts";

// The input of a job that makes what was paid for: the ID of the order. Its first step gets the rest with
// `readPaid`, so it makes nothing for an order that was refunded in the meantime.
export const PaidOrder = Schema.Struct({ orderId: PublicId });

export interface PaidJob extends Job {
  readonly input: typeof PaidOrder;
}

export interface Price {
  // In the smallest unit of the currency: 1200 with "usd" is 12.00 USD. No caller ever sends a price.
  readonly amount: number;
  // An ISO 4217 code in lower case, such as "eur".
  readonly currency: string;
  // What the buyer reads at Checkout.
  readonly title: string;
  // Where the buyer lands after paying, such as /r?id=<id>. The ID is in the query string, because
  // the traces keep a path.
  readonly page: (id: PublicId) => string;
  // Where the buyer lands after going back from Checkout without paying: the page that sells it.
  readonly backTo: string;
  // The job that makes what was paid for. It starts once, in the step that marks the order paid.
  readonly makes: PaidJob;
}

// How a caller wants to pay. checkout: a person pays on Stripe's page.
export interface Payment {
  readonly by: "checkout";
}

// What an unpaid call gets. A person pays at `payAt`. The order `id` may be read by whoever has it.
export interface Ask {
  readonly pay: "checkout";
  readonly id: PublicId;
  readonly payAt: string;
}

// The answer to a call that is not paid yet. Nothing was sold.
export class PaymentRequired extends Data.TaggedError("PaymentRequired")<{ readonly ask: Ask }> {
  readonly code = "payment-required";
}

// The key already bought something else, or its order is closed. A new key makes a new order.
export class OrderKeyReused extends Data.TaggedError("OrderKeyReused") {
  readonly code = "idempotency-key-reused";
}

// The output of every action with a price. `receipt` is null when Stripe mails it to the buyer.
export const Sold = Schema.Struct({ id: PublicId, receipt: Schema.NullOr(Schema.String) });

export interface Sale {
  // The name of the action, and what it was asked to do.
  readonly action: string;
  readonly input: Schema.Json;
  readonly price: Price;
  // The caller's idempotency key. One key is one order, for good.
  readonly requestKey: string;
}

export interface PaymentsContract {
  // For the gate only. Saves the order before it calls Stripe, and succeeds only when Stripe says that
  // this order is paid. The same key gives the same order and the same place to pay.
  readonly settle: (
    sale: Sale,
    payment: Payment | null,
  ) => Effect.Effect<typeof Sold.Type, PaymentRequired | OrderKeyReused, JobWake>;
}

export class Payments extends Context.Service<Payments, PaymentsContract>()("Payments") {}
