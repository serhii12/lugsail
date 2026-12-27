import { Clock, Effect } from "effect";

import { newJob } from "../../jobs/jobs.ts";
import { jobs, type OrdersContract, type StripePointer } from "../orders.ts";
import { changedSince } from "./stripe.ts";
import type { Shop } from "./sync.ts";

// Longer than the webhook and the page need, so most orders are never asked about here.
const OPEN_FOR_MS = 10 * 60_000;

// As long as Stripe tries to deliver an event. Each run looks at the same days again, and the cause of a
// job keeps out what an earlier run found.
const LOOK_BACK_MS = 3 * 24 * 60 * 60_000;

interface Missed {
  readonly pointer: StripePointer;
  readonly cause: string;
}

const openOrders = ({ store }: Shop, run: string, now: number) =>
  Effect.map(store.takeUnsettled(now - OPEN_FOR_MS, now), (sessions) =>
    sessions.map((id): Missed => ({
      pointer: { kind: "checkout-session", id },
      cause: `${id}/${run}`,
    })),
  );

// With the status in the cause, so that a refund that fails later counts again.
const changedPayments = ({ stripe }: Shop, path: "refunds" | "disputes", now: number) =>
  Effect.map(changedSince(stripe, path, now - LOOK_BACK_MS), (items) =>
    items.flatMap(({ id, status, payment_intent: payment }): ReadonlyArray<Missed> =>
      payment === null
        ? []
        : [{ pointer: { kind: "payment-intent", id: payment }, cause: `${id}/${status}` }],
    ),
  );

export const catchUp =
  (shop: Shop): OrdersContract["catchUp"] =>
  (part, run) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      const missed = yield* part === "open-orders"
        ? openOrders(shop, run, now)
        : changedPayments(shop, part, now);

      yield* shop.store.startSyncs(
        missed.map(({ pointer, cause }) => newJob(jobs.syncStripe, pointer, { cause, now })),
      );
    });
