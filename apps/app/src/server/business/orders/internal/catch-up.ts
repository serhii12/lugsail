import { Array, Clock, Effect } from "effect";

import { newJob, type Series } from "../../jobs/jobs.ts";
import { jobs } from "../orders.ts";
import type { Ask } from "../store.ts";
import type { StripeNewsContract, StripePointer } from "./stripe-news.ts";
import { changedSince } from "./stripe.ts";
import type { Shop } from "./sync.ts";

// Longer than the webhook and the page need, so most orders are never asked about here.
const OPEN_FOR_MS = 10 * 60_000;

// As long as Stripe tries to deliver an event. Each run looks at the same days again, and asks only
// about what no earlier run asked, or where its job failed for good.
const LOOK_BACK_MS = 3 * 24 * 60 * 60_000;

// How many jobs ask about one status of a refund or a dispute. When all of them failed for good, somebody
// has to look: docs/operations.md shows them.
const MAX_ASKS = 3;

// How many jobs go into one step of the database.
const AT_ONCE = 50;

interface Missed {
  readonly pointer: StripePointer;
  readonly cause: string;
  readonly again?: Series;
}

const askAbout = ({ pointer, cause, again }: Missed, now: number): Ask => {
  const job = newJob(jobs.syncStripe, pointer, { cause, now });

  return again === undefined ? job : { ...job, again };
};

const openOrders = ({ store }: Shop, run: string, now: number) =>
  Effect.map(store.takeUnsettled(now - OPEN_FOR_MS, now), (sessions) =>
    sessions.map((id): Missed => ({
      pointer: { kind: "checkout-session", id },
      cause: `${id}/${run}`,
    })),
  );

// With the status in the series, so that a refund that fails later counts again.
const changedPayments = (
  { stripe }: Shop,
  path: "refunds" | "disputes",
  { run, now }: { readonly run: string; readonly now: number },
) =>
  Effect.map(changedSince(stripe, path, now - LOOK_BACK_MS), (items) =>
    items.flatMap(({ id, status, payment_intent: payment }): ReadonlyArray<Missed> => {
      const series = `${id}/${status}`;

      return payment === null
        ? []
        : [
            {
              pointer: { kind: "payment-intent", id: payment },
              cause: `${series}/${run}`,
              again: { series, atMost: MAX_ASKS },
            },
          ];
    }),
  );

export const catchUp =
  (shop: Shop): StripeNewsContract["catchUp"] =>
  (part, run) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      const missed = yield* part === "open-orders"
        ? openOrders(shop, run, now)
        : changedPayments(shop, part, { run, now });

      const asks = missed.map((each) => askAbout(each, now));

      // One after the other. When one breaks, the next try starts only the jobs that are not there yet.
      yield* Effect.forEach(Array.chunksOf(asks, AT_ONCE), shop.store.startJobs, { discard: true });
    });
