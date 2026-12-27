import { Clock, Effect, Option } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import type { PublicId } from "../../../foundation/ids.ts";
import { type Action, implement, Refused } from "../../action/action.ts";
import { Email, EmailAddress } from "../../email/email.ts";
import { implementJob, JobWake, newJob, StepFailed } from "../../jobs/jobs.ts";
import type { Price } from "../../payments/payments.ts";
import { actions, emails, jobs, Orders } from "../orders.ts";
import { OrderStore } from "../store.ts";
import { StripeNews, type StripeNewsContract } from "./stripe-news.ts";

const failed = {
  StripeUnreachable: () =>
    Effect.fail(new StepFailed({ outcome: "retry", code: "stripe-unreachable" })),
  PaymentsOff: () => Effect.fail(new StepFailed({ outcome: "not-here", code: "payments-are-off" })),
} as const;

// Only A to Z. The Kelvin sign also has the small letter k, and would make another address the same.
const inSmallLetters = (address: string): string =>
  address.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase());

const DAY_MS = 24 * 60 * 60_000;

// The cause keeps a second mail of the day out, whatever key the call has.
const linksMail = (address: string, now: number) =>
  Effect.map(
    Effect.promise(() => sha256Hex(address)),
    (hash) =>
      newJob(
        jobs.sendOrderLinks,
        { email: EmailAddress.make(address) },
        { cause: `${hash}/${Math.floor(now / DAY_MS)}`, now },
      ),
  );

export const orders = implement(actions, {
  // The mail goes to the addresses that are saved on the orders, never to what the caller typed. The answer
  // does not say whether there are any.
  resendLinks: (_call, { email }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const store = yield* OrderStore;
      const saved = yield* store.savedAddresses(inSmallLetters(email));

      // Each in a step of its own. The owner may erase the buyer after the addresses were read.
      yield* Effect.forEach(
        saved,
        (address) =>
          Effect.flatMap(linksMail(address, now), (mail) => store.startMail(address, mail)),
        { discard: true },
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

const catchUp = (...asked: Parameters<StripeNewsContract["catchUp"]>) =>
  StripeNews.use((service) => service.catchUp(...asked)).pipe(
    Effect.catchTag("StripeUnreachable", failed.StripeUnreachable),
    Effect.as(null),
  );

export const orderJobs = [
  implementJob(jobs.syncStripe, {
    ask_stripe: ({ input, note }) =>
      StripeNews.use((service) => service.sync(input)).pipe(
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
];

// A release with payments off leaves these to one that has them on.
export const saleJobs = [
  implementJob(jobs.sendOrderLinks, {
    write_mail: ({ input: { email: to } }) =>
      Effect.gen(function* () {
        const [path, ...morePaths] = yield* OrderStore.use((store) => store.paidPages(to));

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

// What was paid for, for the first step of the job that makes it. In each status that ORDER_RULES
// refuses, the job waits and uses up no try. It gives up on an order whose input was erased.
export const readPaidInJob = <A extends Action & { readonly price: Price }>(
  sold: A,
  orderId: PublicId,
): Effect.Effect<
  { readonly input: A["input"]["Type"]; readonly email: string | null },
  StepFailed,
  Orders
> =>
  Orders.use((service) => service.readPaid(sold, orderId)).pipe(
    Effect.mapError(
      ({ code }) => new StepFailed({ outcome: code === "not-found" ? "give-up" : "on-hold", code }),
    ),
  );
