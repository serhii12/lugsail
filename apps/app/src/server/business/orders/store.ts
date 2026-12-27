// Where orders are kept, for the feature itself and the database adapters. A product needs only orders.ts.
import { Context, type Effect, type Option, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import type { NewJob, Series } from "../jobs/jobs.ts";
import type { OrderKeyReused } from "../payments/payments.ts";
import { OrderStatus } from "./orders.ts";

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

// With `again`, the job is one of a series, and starts only when every earlier one failed for good.
export interface Ask extends NewJob {
  readonly again?: Series;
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
  // Moves the order and writes the event. In the same step, the job of the order is put on hold, or goes on
  // when the order is paid again. Does nothing and gives false when another answer of Stripe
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
  // The addresses of paid orders that are this one in small letters. Usually one, and at most five.
  readonly savedAddresses: (address: string) => Effect.Effect<ReadonlyArray<string>>;
  // The pages of the paid orders of a saved address, newest first, at most 50.
  readonly paidPages: (savedAddress: string) => Effect.Effect<ReadonlyArray<string>>;
  // Adds the job of a mail to a saved address when its cause is new. Adds nothing when no paid order holds
  // the address in that step, so one that was erased is never saved again.
  readonly startMail: (savedAddress: string, job: NewJob) => Effect.Effect<void>;
  // Adds the jobs whose cause is new.
  readonly startJobs: (jobs: ReadonlyArray<Ask>) => Effect.Effect<void>;
  // The sessions of open orders from before this time, those that wait longest for an answer first. At
  // most a hundred, and the next call gives others.
  readonly takeUnsettled: (
    openedBefore: number,
    now: number,
  ) => Effect.Effect<ReadonlyArray<string>>;
  // Removes the orders from before this time that never got a session. At least a day ago.
  readonly purge: (openedBefore: number) => Effect.Effect<void>;
}

export class OrderStore extends Context.Service<OrderStore, OrderStoreContract>()("OrderStore") {}
