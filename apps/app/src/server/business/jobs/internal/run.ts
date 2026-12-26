import { Clock, Effect, Exit, Option } from "effect";

import type { Budget } from "../jobs.ts";
import type { Held, JobMove, JobStoreContract } from "../store.ts";
import { type ReadyJob, runStep } from "./bind.ts";

const attempt = <R>(store: JobStoreContract, job: ReadyJob<R>, held: Held, { tell }: Budget) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const output = yield* runStep(job, held, new AbortController().signal).pipe(Effect.orDie);
    const now = yield* Clock.currentTimeMillis;
    const move: JobMove = held.isLast ? { to: "done" } : { to: "next", output };
    const isOurs = yield* store.record(held, move, now);

    tell({
      job: held.name,
      step: held.step,
      ref: held.id.slice(0, 8),
      tries: held.tries,
      outcome: isOurs ? move.to : "taken-over",
      code: null,
      error: null,
      durationMs: now - started,
    });
  });

export const runDue = <R>(
  store: JobStoreContract,
  ready: ReadonlyArray<ReadyJob<R>>,
  budget: Budget,
) =>
  Effect.gen(function* () {
    const jobs = new Map(ready.map((each) => [each.job.name, each]));
    const names = [...jobs.keys()];
    const endsAt = (yield* Clock.currentTimeMillis) + budget.forMs;
    let left = budget.atMost;

    const worker = Effect.gen(function* () {
      while (left > 0) {
        left -= 1;

        const now = yield* Clock.currentTimeMillis;
        const claim = { names, fitsMs: endsAt - now, maxRunning: budget.maxRunning, now };
        const held = Option.getOrNull(yield* store.claim(claim));
        const job = jobs.get(held?.name ?? "");

        if (held === null || job === undefined) {
          return;
        }

        yield* attempt(store, job, held, budget);
      }
    });

    // A worker that breaks does not stop the others.
    const ended = yield* Effect.forEach(
      Array.from({ length: budget.atOnce }),
      () => Effect.exit(worker),
      { concurrency: "unbounded" },
    );

    yield* Exit.asVoidAll(ended);
  });
