import { Effect, Option, Schema } from "effect";

import { OrderKeyReused } from "../../payments/payments.ts";
import type { NewOrder, OrderStatus, SavedOrder } from "../orders.ts";

const SessionStatus = Schema.Literals(["open", "complete", "expired"]);
const PaymentStatus = Schema.Literals(["paid", "unpaid", "no_payment_required"]);

const RefundStatus = Schema.Literals([
  "pending",
  "requires_action",
  "succeeded",
  "failed",
  "canceled",
]);

const DisputeStatus = Schema.Literals([
  "warning_needs_response",
  "warning_under_review",
  "warning_closed",
  "needs_response",
  "under_review",
  "appeal_needs_response",
  "appeal_under_review",
  "won",
  "lost",
  "prevented",
]);

// The fields of Stripe's objects that decide the status of an order. A value that is not listed here
// stops the reading, so it can never open an order.
export const CheckoutSession = Schema.Struct({
  id: Schema.String,
  client_reference_id: Schema.NullOr(Schema.String),
  amount_total: Schema.NullOr(Schema.Int),
  currency: Schema.NullOr(Schema.String),
  status: SessionStatus,
  payment_status: PaymentStatus,
  url: Schema.NullOr(Schema.String),
  customer_details: Schema.NullOr(Schema.Struct({ email: Schema.NullOr(Schema.String) })),
  payment_intent: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      status: Schema.Literals([
        "requires_payment_method",
        "requires_confirmation",
        "requires_action",
        "processing",
        "requires_capture",
        "canceled",
        "succeeded",
      ]),
    }),
  ),
});

export type CheckoutSession = typeof CheckoutSession.Type;

export const Refund = Schema.Struct({
  id: Schema.String,
  amount: Schema.Int,
  status: Schema.NullOr(RefundStatus),
});

export const Dispute = Schema.Struct({ id: Schema.String, status: DisputeStatus });

export interface Reading {
  readonly session: CheckoutSession;
  // Those of the payment. Empty while nothing is paid.
  readonly refunds: ReadonlyArray<typeof Refund.Type>;
  readonly disputes: ReadonlyArray<typeof Dispute.Type>;
  // False when Stripe had more of them than we read.
  readonly isWhole: boolean;
}

// The bank took the money back, or still may. An inquiry (warning_*) has not, and a prevented dispute
// gives the money back as a refund, if at all.
const TAKEN_BACK: ReadonlySet<typeof DisputeStatus.Type> = new Set([
  "needs_response",
  "under_review",
  "appeal_needs_response",
  "appeal_under_review",
  "lost",
]);

// A payment that takes days ended with no money, and the buyer cannot try again in this session.
const FAILED: ReadonlySet<string> = new Set(["canceled", "requires_payment_method"]);

const isPaid = ({ status, payment_status }: CheckoutSession): boolean =>
  status === "complete" && payment_status === "paid";

const isOver = ({ status, payment_status, payment_intent }: CheckoutSession): boolean =>
  payment_status === "unpaid" &&
  (status === "expired" ||
    (status === "complete" && payment_intent !== null && FAILED.has(payment_intent.status)));

// The payment of a session that Stripe calls paid, or null. The only place that decides it.
export const paymentOf = (session: CheckoutSession): string | null =>
  isPaid(session) ? (session.payment_intent?.id ?? null) : null;

// The status that Stripe's answer gives to an order. A partial refund leaves it paid. An answer that is
// not whole may hide a refund or a dispute, so it closes the order as a dispute does.
export const statusFrom = ({ session, refunds, disputes, isWhole }: Reading): OrderStatus => {
  if (paymentOf(session) === null) {
    return isOver(session) ? "expired" : "open";
  }

  if (disputes.some(({ status }) => TAKEN_BACK.has(status))) {
    return "disputed";
  }

  const refunded = refunds
    .filter(({ status }) => status === "succeeded")
    .reduce((sum, { amount }) => sum + amount, 0);

  if (refunded >= (session.amount_total ?? 0)) {
    return "refunded";
  }

  return isWhole ? "paid" : "disputed";
};

// Whether Stripe made the session for this order, and for the money that the order asks.
export const isForOrder = (
  { id, amount, currency }: SavedOrder,
  session: CheckoutSession,
): boolean =>
  session.client_reference_id === id &&
  session.amount_total === amount &&
  session.currency === currency;

// The session that an order holds after `attach`.
export const sessionOf = (
  found: Option.Option<Pick<SavedOrder, "checkoutSessionId">>,
): Effect.Effect<string> =>
  Option.isSome(found) && found.value.checkoutSessionId !== null
    ? Effect.succeed(found.value.checkoutSessionId)
    : Effect.die(new Error("There is no such order"));

// The order that a key already has. Refuses when that one is for something else.
export const sameOrder = (
  found: Option.Option<SavedOrder>,
  { action, input }: Pick<NewOrder, "action" | "input">,
): Effect.Effect<SavedOrder, OrderKeyReused> =>
  Option.isSome(found) && found.value.action === action && found.value.input === input
    ? Effect.succeed(found.value)
    : Effect.fail(new OrderKeyReused());
