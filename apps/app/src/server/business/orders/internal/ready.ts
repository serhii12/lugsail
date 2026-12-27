import { Clock, Effect, Option } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { implement, Refused } from "../../action/action.ts";
import { Email } from "../../email/email.ts";
import { implementJob, JobWake, newJob, StepFailed } from "../../jobs/jobs.ts";
import { actions, emails, jobs, Orders, type OrdersContract, OrderStore } from "../orders.ts";

const failed = {
  StripeUnreachable: () =>
    Effect.fail(new StepFailed({ outcome: "retry", code: "stripe-unreachable" })),
  PaymentsOff: () => Effect.fail(new StepFailed({ outcome: "not-here", code: "payments-are-off" })),
} as const;

// Only A to Z. The Kelvin sign also has the small letter k, and would make another address the same.
const inSmallLetters = (address: string): string =>
  address.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase());

const DAY_MS = 24 * 60 * 60_000;

export const orders = implement(actions, {
  // Whether the address is known stays in the store, so no answer can tell it. The cause keeps a second
  // mail of the day out, whatever key the call has.
  resendLinks: (_call, { email }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const address = inSmallLetters(email);
      const hash = yield* Effect.promise(() => sha256Hex(address));
      const cause = `${hash}/${Math.floor(now / DAY_MS)}`;

      yield* OrderStore.use((store) =>
        store.startLinks(address, newJob(jobs.sendOrderLinks, { email }, { cause, now })),
      );
      yield* JobWake.use((wake) => wake.soon);

      return null;
    }),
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
        Effect.tap((said) =>
          Effect.sync(() => {
            if (said === "second-payment") {
              note(said);
            }
          }),
        ),
        Effect.catchTags(failed),
        Effect.as(null),
      ),
  }),
  implementJob(jobs.sendOrderLinks, {
    write_mail: ({ input: { email: to } }) =>
      Effect.gen(function* () {
        const [path, ...morePaths] = yield* OrderStore.use((store) =>
          store.paidPages(inSmallLetters(to)),
        );

        return path === undefined
          ? null
          : yield* Email.use((mails) =>
              mails.write(emails.orderLinks, { to, values: {}, path, morePaths }),
            );
      }),
    send_mail: ({ made, key }) => {
      const mail = made("write_mail");

      return mail === null
        ? Effect.succeed(null)
        : Email.use((mails) => mails.send(mail, key)).pipe(Effect.as(null));
    },
  }),
  implementJob(jobs.repairOrders, {
    open_orders: ({ jobId }) => catchUp("open-orders", jobId),
    refunds: ({ jobId }) => catchUp("refunds", jobId),
    disputes: ({ jobId }) => catchUp("disputes", jobId),
  }),
];
