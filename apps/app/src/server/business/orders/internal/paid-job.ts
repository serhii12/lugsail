import { Effect, Schema } from "effect";

import { newPublicId, type PublicId } from "../../../foundation/ids.ts";
import { newJob } from "../../jobs/jobs.ts";
import type { Sale } from "../../payments/payments.ts";
import type { SavedOrder } from "../orders.ts";

const SavedJob = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    cause: Schema.String,
    input: Schema.String,
    steps: Schema.Array(Schema.Struct({ name: Schema.String, timeoutMs: Schema.Int })),
  }),
);

// Decided when the order is opened, so any release that sees the payment can start it.
export const saleJob = ({ makes }: Sale["price"], orderId: PublicId): string => {
  const { name, cause, input, steps } = newJob(makes, { orderId }, { cause: orderId, now: 0 });

  return JSON.stringify({ name, cause, input, steps } satisfies typeof SavedJob.Type);
};

// With an ID that no other try has.
export const jobOf = ({ makes }: SavedOrder, now: number) =>
  Schema.decodeUnknownEffect(SavedJob)(makes).pipe(
    Effect.map((job) => ({ ...job, id: newPublicId(), now })),
    Effect.orDie,
  );
