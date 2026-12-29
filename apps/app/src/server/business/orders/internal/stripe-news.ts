import { Context, Data, type Effect, Schema } from "effect";

import type { JobWake } from "../../jobs/jobs.ts";

// Never what changed: that is always asked.
export const StripePointer = Schema.Struct({
  kind: Schema.Literals(["checkout-session", "payment-intent"]),
  id: Schema.String,
});

export type StripePointer = typeof StripePointer.Type;

// The same question may work later.
export class StripeUnreachable extends Data.TaggedError("StripeUnreachable") {}

export class PaymentsOff extends Data.TaggedError("PaymentsOff") {}

interface StripeNewsContract {
  // Safe to repeat, in any order and at once. second-payment: the buyer paid twice for this order,
  // and the owner has to pay one back. It says so once.
  readonly sync: (
    pointer: StripePointer,
  ) => Effect.Effect<"synced" | "second-payment", StripeUnreachable | PaymentsOff, JobWake>;
  // `run` is the same for each try of one run.
  readonly catchUp: (
    part: "open-orders" | "refunds" | "disputes",
    run: string,
  ) => Effect.Effect<void, StripeUnreachable>;
}

export type { StripeNewsContract };

export class StripeNews extends Context.Service<StripeNews, StripeNewsContract>()("StripeNews") {}
