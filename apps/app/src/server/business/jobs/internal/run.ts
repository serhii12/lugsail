import { Cause, Clock, Effect, Exit, Option, Random } from "effect";

import { classifyFailure } from "../../../foundation/failure.ts";
import type { Budget, Job } from "../jobs.ts";
import type { Held, JobMove, JobStoreContract } from "../store.ts";
import { type ReadyJob, runStep } from "./bind.ts";
import { addable } from "./declare.ts";
import { LAST_TRY_MS, moveAfterFailure, safeCode, whyNotTry } from "./retries.ts";
import { StepFailed } from "./step-failed.ts";

const unknownJob = new StepFailed({ outcome: "give-up", code: "unknown-job" });

const timedOut = Effect.fail(new StepFailed({ outcome: "retry", code: "timed-out" }));

// The signal ends too, however the step ends.
const inLimit = <R>(job: ReadyJob<R>, held: Held, note: (code: string) => void) =>
  Effect.suspend(() => {
    const stop = new AbortController();

    return Effect.suspend(() => runStep(job, held, { signal: stop.signal, note })).pipe(
      Effect.ensuring(Effect.sync(() => stop.abort())),
      Effect.timeoutOrElse({ duration: held.timeoutMs, orElse: () => timedOut }),
    );
  });

interface Failure {
  readonly failed: StepFailed;
  readonly error: string | null;
}

const failureOf = (cause: Cause.Cause<StepFailed>): Failure => {
  if (Cause.hasInterruptsOnly(cause)) {
    return { failed: new StepFailed({ outcome: "retry", code: "host-stopped" }), error: null };
  }

  const failed = Cause.squash(cause);

  return failed instanceof StepFailed
    ? { failed, error: null }
    : {
        failed: new StepFailed({ outcome: "retry", code: "step-broke" }),
        error: failed instanceof Error ? classifyFailure(failed).name : "Unknown",
      };
};

const succeeded = ({ isLast }: Held, output: string): JobMove =>
  isLast ? { to: "done" } : { to: "next", output };

interface Run extends Budget {
  readonly endsAt: number;
}

// Cannot be stopped between the end of a step and its record, or a paid step would run again.
const attempt = <R>(
  store: JobStoreContract,
  job: ReadyJob<R> | undefined,
  held: Held,
  { tell, endsAt }: Run,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      let noted: string | null = null;

      const note = (said: string) => {
        noted = safeCode({ code: said });
      };

      const refused = job === undefined ? unknownJob : whyNotTry(held, { now: started, endsAt });

      const exit = yield* Effect.exit(
        job === undefined || refused !== null
          ? Effect.fail(refused ?? unknownJob)
          : restore(inLimit(job, held, note)),
      );

      const now = yield* Clock.currentTimeMillis;
      const jitter = yield* Random.next;

      const { move, code, error } = Exit.match(exit, {
        onSuccess: (output) => ({ move: succeeded(held, output), code: null, error: null }),
        onFailure: (cause) => {
          const { failed, error: name } = failureOf(cause);

          return {
            move: moveAfterFailure(held, failed, { now, jitter }),
            code: safeCode(failed),
            error: name,
          };
        },
      });

      const isOurs = yield* store.record(held, move, now);
      const outcome = isOurs ? move.to : "taken-over";

      yield* Effect.annotateCurrentSpan("job.outcome", outcome);
      tell({
        job: held.name,
        step: held.step,
        ref: held.id.slice(0, 8),
        tries: held.tries,
        outcome,
        code,
        error,
        note: noted,
        durationMs: now - started,
      });
    }),
  ).pipe(
    Effect.withSpan(
      "run_step",
      { attributes: { "job.name": held.name, "job.step": held.step } },
      { captureStackTrace: false },
    ),
  );

// The cause is the period, so of all the runs in one period, the first adds the job.
const periodJobs = (
  jobs: ReadonlyArray<Job>,
  { periodAt, now }: { readonly periodAt: number; readonly now: number },
) =>
  jobs.flatMap((job) =>
    job.everyMinutes === undefined
      ? []
      : [
          addable(
            job,
            {},
            { cause: String(Math.floor(periodAt / (job.everyMinutes * 60_000))), now },
          ),
        ],
  );

export const runDue = <R>(
  store: JobStoreContract,
  ready: ReadonlyArray<ReadyJob<R>>,
  budget: Budget,
) =>
  Effect.gen(function* () {
    const jobs = new Map(ready.map((each) => [each.job.name, each]));
    const names = [...jobs.keys()];
    const started = yield* Clock.currentTimeMillis;
    const endsAt = started + budget.forMs;
    let left = budget.atMost;

    // `now` stays the real time: with a planned time ahead of it, this run could not take the job.
    const periodic = periodJobs(
      ready.map(({ job }) => job),
      { periodAt: budget.plannedAt ?? started, now: started },
    );

    if (periodic.length > 0) {
      yield* store.add(periodic);
    }

    const worker = Effect.gen(function* () {
      while (left > 0 && budget.closing?.aborted !== true) {
        left -= 1;

        const now = yield* Clock.currentTimeMillis;

        const claimed = yield* store.claim({
          names,
          fitsMs: endsAt - now,
          maxRunning: budget.maxRunning,
          now,
          anyDueBefore: now - LAST_TRY_MS,
        });

        if (Option.isNone(claimed)) {
          return;
        }

        const held = claimed.value;

        yield* attempt(store, jobs.get(held.name), held, { ...budget, endsAt });
      }
    });

    const ended = yield* Effect.forEach(
      Array.from({ length: budget.atOnce }),
      () => Effect.exit(worker),
      { concurrency: "unbounded" },
    );

    yield* Exit.asVoidAll(ended);
  });
