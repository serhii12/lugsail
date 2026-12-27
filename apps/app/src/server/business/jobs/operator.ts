// What a person can do from a terminal, and no request can. Only hosting/ may import this file.
import { Clock, Effect, Option, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import { windowOf } from "./internal/retries.ts";
import { type AgainWindow, JobStore, type Looked, type Seen } from "./store.ts";

export interface FailedJob extends Seen {
  readonly outcome: "failed";
  // The start of the ID, as in the log. Show this one, because whoever has the whole ID can read the job.
  readonly ref: string;
  readonly name: string;
  readonly failedAt: number | null;
}

export interface NotAgain {
  readonly outcome:
    | "not-found"
    // It waits, runs or is done. Or it changed after the person looked at it.
    | "not-failed"
    // What the job needs was taken back, such as the payment of its order.
    | "on-hold";
}

export interface Started {
  readonly outcome: "started";
  readonly ref: string;
  readonly window: AgainWindow;
}

const isPublicId = Schema.is(PublicId);

const refOf = (id: PublicId): string => id.slice(0, 8);

const whyNot = (looked: Option.Option<Looked>): NotAgain => {
  if (Option.isNone(looked)) {
    return { outcome: "not-found" };
  }

  const { status, held } = looked.value;

  return { outcome: status === "failed" && held ? "on-hold" : "not-failed" };
};

// Changes nothing. `id` is what the person typed.
export const findFailedJob = (id: string): Effect.Effect<FailedJob | NotAgain, never, JobStore> =>
  Effect.gen(function* () {
    const store = yield* JobStore;
    const looked = isPublicId(id) ? yield* store.look(id) : Option.none<Looked>();

    if (Option.isNone(looked) || looked.value.status !== "failed" || looked.value.held) {
      return whyNot(looked);
    }

    const { id: found, name, step, failedAt, firstTriedAt } = looked.value;
    const window = windowOf(firstTriedAt, yield* Clock.currentTimeMillis);

    return {
      outcome: "failed" as const,
      id: found,
      ref: refOf(found),
      name,
      step,
      failedAt,
      firstTriedAt,
      window,
    };
  }).pipe(Effect.withSpan("jobs.findFailedJob"));

// Lets the job go on at the step where it failed: the same ID, the same key, and the outputs of the earlier
// steps. Only while it is as the person saw it, because that is what they said yes to.
export const runJobAgain = (seen: Seen): Effect.Effect<Started | NotAgain, never, JobStore> =>
  Effect.gen(function* () {
    const store = yield* JobStore;
    const isStarted = yield* store.runAgain(seen, yield* Clock.currentTimeMillis);

    return isStarted
      ? { outcome: "started" as const, ref: refOf(seen.id), window: seen.window }
      : whyNot(yield* store.look(seen.id));
  }).pipe(Effect.withSpan("jobs.runJobAgain"));
