import { Effect, Option } from "effect";

import { implement, Refused } from "../../action/action.ts";
import { implementJob, StepFailed } from "../../jobs/jobs.ts";
import { actions, jobs, Orders, type OrdersContract } from "../orders.ts";

const failed = {
  StripeUnreachable: () =>
    Effect.fail(new StepFailed({ outcome: "retry", code: "stripe-unreachable" })),
  PaymentsOff: () => Effect.fail(new StepFailed({ outcome: "not-here", code: "payments-are-off" })),
} as const;

export const orders = implement(actions, {
  readOrder: (_call, { id }) =>
    Orders.use((service) => service.read(id)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new Refused("not-found")),
          onSome: Effect.succeed,
        }),
      ),
    ),
});

const catchUp = (...asked: Parameters<OrdersContract["catchUp"]>) =>
  Orders.use((service) => service.catchUp(...asked)).pipe(
    Effect.catchTag("StripeUnreachable", failed.StripeUnreachable),
    Effect.as(null),
  );

export const orderJobs = [
  implementJob(jobs.syncStripe, {
    ask_stripe: ({ input, note }) =>
      Orders.use((service) => service.sync(input)).pipe(
        Effect.tap((said) => Effect.sync(() => note(said))),
        Effect.catchTags(failed),
        Effect.as(null),
      ),
  }),
  implementJob(jobs.repairOrders, {
    open_orders: ({ jobId }) => catchUp("open-orders", jobId),
    refunds: ({ jobId }) => catchUp("refunds", jobId),
    disputes: ({ jobId }) => catchUp("disputes", jobId),
  }),
];
