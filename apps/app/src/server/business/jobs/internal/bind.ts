import { Effect, Schema } from "effect";

import type { Job, Step, StepCall } from "../jobs.ts";
import type { Held } from "../store.ts";
import { StepFailed } from "./step-failed.ts";

type Run<J extends Job, S extends Step, R> = (
  call: StepCall<J>,
) => Effect.Effect<S["output"]["Type"], StepFailed, R>;

export type StepRuns<J extends Job> = {
  readonly [K in keyof J["steps"]]: Run<J, J["steps"][K], unknown>;
};

export type JobServices<Rs> = Rs[keyof Rs] extends (
  ...args: never
) => Effect.Effect<unknown, unknown, infer R>
  ? R
  : never;

type Around = Pick<StepCall<Job>, "signal" | "note">;

const RUN: unique symbol = Symbol("run");

// A job with its step functions, ready for a runner.
export interface ReadyJob<R> {
  readonly job: Job;
  // Gives the output as JSON.
  readonly [RUN]: (held: Held, on: Around) => Effect.Effect<string, StepFailed, R>;
}

const MAX_OUTPUT_BYTES = 64 * 1024;

const toJson = (
  { output }: Step,
  value: Step["output"]["Type"],
): Effect.Effect<string, StepFailed> =>
  Schema.encodeUnknownEffect(output)(value).pipe(
    Effect.map((encoded) => JSON.stringify(encoded)),
    Effect.orDie,
    Effect.filterOrFail(
      (json) => new TextEncoder().encode(json).length <= MAX_OUTPUT_BYTES,
      () => new StepFailed({ outcome: "give-up", code: "output-too-large" }),
    ),
  );

const outputOf = ({ steps }: Job, { step, made }: Held, wanted: string): Step["output"]["Type"] => {
  const [schema, saved] = [steps[wanted], made.get(wanted)];

  if (schema === undefined || saved === undefined) {
    throw new Error(`The step ${step} asks for the output of ${wanted}, which has not run yet.`);
  }

  return Schema.decodeUnknownSync(schema.output)(JSON.parse(saved));
};

// The first signature keeps the types of each step. The body needs only what they share.
export function bindJob<J extends Job, Rs extends StepRuns<J>>(
  job: J,
  runs: Rs,
): ReadyJob<JobServices<Rs>>;
export function bindJob(job: Job, runs: StepRuns<Job>): ReadyJob<unknown> {
  return {
    job,
    [RUN]: (held, on) =>
      Effect.gen(function* () {
        const [step, run] = [job.steps[held.step], runs[held.step]];

        // The row is from another release. That one may still run, and take it.
        if (step === undefined || run === undefined) {
          return yield* new StepFailed({ outcome: "not-here", code: "unknown-step" });
        }

        const input = yield* Schema.decodeUnknownEffect(job.input)(JSON.parse(held.input)).pipe(
          Effect.orDie,
        );

        const output = yield* run({
          jobId: held.id,
          input,
          made: (wanted) => outputOf(job, held, wanted),
          key: `${held.name}/${held.step}/${held.id}`,
          ...on,
        });

        return yield* toJson(step, output);
      }),
  };
}

export const runStep = <R>(
  ready: ReadyJob<R>,
  held: Held,
  on: Around,
): Effect.Effect<string, StepFailed, R> => ready[RUN](held, on);
