import { Clock, Effect, Option, Schema } from "effect";

import { newPublicId, PublicId } from "../../foundation/ids.ts";
import { newJob } from "../jobs/jobs.ts";
import { jobs, type OrderStatus } from "./orders.ts";
import { OrderStore } from "./store.ts";

export interface OrderForSync {
  readonly outcome: "found";
  readonly id: PublicId;
  // Show this one, because whoever has the whole ID can open the order.
  readonly ref: string;
  readonly status: OrderStatus;
}

export interface NotSynced {
  readonly outcome: "not-found" | "no-session";
}

export interface SyncAsked {
  // already-queued: an earlier command added a job that waits or runs.
  readonly outcome: "queued" | "already-queued";
  readonly ref: string;
}

const isPublicId = Schema.is(PublicId);

const look = (id: string) =>
  Effect.gen(function* () {
    const store = yield* OrderStore;
    const order = isPublicId(id) ? Option.getOrNull(yield* store.find(id)) : null;

    if (order === null) {
      return { outcome: "not-found" as const };
    }

    const { checkoutSessionId: sessionId, status } = order;

    return sessionId === null
      ? { outcome: "no-session" as const }
      : { outcome: "found" as const, id: order.id, ref: order.id.slice(0, 8), status, sessionId };
  });

// Changes nothing. `id` is what the person typed.
export const findOrderForSync = (
  id: string,
): Effect.Effect<OrderForSync | NotSynced, never, OrderStore> =>
  look(id).pipe(
    Effect.map((seen) => {
      if (seen.outcome !== "found") {
        return seen;
      }

      const { sessionId: _private, ...shown } = seen;

      return shown;
    }),
    Effect.withSpan("orders.findOrderForSync"),
  );

// Only adds the job. What Stripe says then decides, and never the person.
export const queueOrderSync = ({
  id,
}: Pick<OrderForSync, "id">): Effect.Effect<SyncAsked | NotSynced, never, OrderStore> =>
  Effect.gen(function* () {
    const seen = yield* look(id);

    if (seen.outcome !== "found") {
      return seen;
    }

    const { ref, sessionId } = seen;
    const series = `operator/${sessionId}`;

    const job = newJob(
      jobs.syncStripe,
      { kind: "checkout-session", id: sessionId },
      { cause: `${series}/${newPublicId()}`, now: yield* Clock.currentTimeMillis },
    );

    const isAdded = yield* OrderStore.use((store) => store.startAlone(job, series));

    return { outcome: isAdded ? ("queued" as const) : ("already-queued" as const), ref };
  }).pipe(Effect.withSpan("orders.queueOrderSync"));
