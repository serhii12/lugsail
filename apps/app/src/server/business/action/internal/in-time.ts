import { Clock, Effect, Fiber, Option } from "effect";

import { DeadlineExceeded } from "../../../foundation/deadline-exceeded.ts";

const tooLate = Effect.die(new DeadlineExceeded());

// Never starts the work after the deadline, and stops waiting at the deadline also when the work
// cannot be stopped.
export const waitUntil = <A, E, R>(
  deadline: number,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const remaining = deadline - (yield* Clock.currentTimeMillis);

    if (remaining <= 0) {
      return yield* tooLate;
    }

    const fiber = yield* Effect.forkDetach(work);
    const stop = Effect.sync(() => fiber.interruptUnsafe());

    const exit = yield* Effect.interruptible(
      Effect.timeoutOption(Fiber.await(fiber), remaining),
    ).pipe(Effect.onInterrupt(() => stop));

    return yield* Option.getOrElse(exit, () => Effect.andThen(stop, tooLate));
  });

// The same, and drops a late answer. The clock decides, because a timer can fire late.
export const inTime = <A, E, R>(
  deadline: number,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.exit(waitUntil(deadline, work)), (exit) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => (now >= deadline ? tooLate : exit)),
  );
