// Jobs: work that runs after the answer, one step at a time, and survives a crash.
import { Context, type Effect, type Option, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";

export const JobStatus = Schema.Literals(["waiting", "running", "done", "failed"]);

export type JobStatus = typeof JobStatus.Type;

// Every move there is, and the database refuses any other. From running to running, another runner
// takes over a silent one.
export const JOB_MOVES: Readonly<Record<JobStatus, ReadonlyArray<JobStatus>>> = {
  waiting: ["running"],
  running: ["running", "waiting", "done", "failed"],
  done: [],
  failed: [],
};

// What a caller may see. `step` is the one that it waits on, works on or failed at.
export const JobView = Schema.Struct({
  id: PublicId,
  status: JobStatus,
  step: Schema.NullOr(Schema.String),
  // A code, such as mail-refused, when it failed.
  failure: Schema.NullOr(Schema.String),
});

export type JobView = typeof JobView.Type;

// A job to add. Times are Unix milliseconds, and `input` is JSON.
export interface NewJob {
  readonly id: PublicId;
  readonly name: string;
  readonly cause: string;
  readonly input: string;
  readonly steps: ReadonlyArray<{ readonly name: string; readonly timeoutMs: number }>;
  readonly now: number;
}

// The current step of a job, held by one runner until its lease ends.
export interface Held {
  readonly id: PublicId;
  readonly name: string;
  readonly runner: string;
  readonly input: string;
  readonly step: string;
  readonly timeoutMs: number;
  readonly isLast: boolean;
  // This one included. One more than allowed means that every runner went silent.
  readonly tries: number;
  readonly firstTriedAt: number;
  // The saved output of each earlier step, as JSON.
  readonly made: ReadonlyMap<string, string>;
}

export type JobMove =
  | { readonly to: "next"; readonly output: string }
  | { readonly to: "done" }
  | { readonly to: "retry"; readonly at: number }
  | { readonly to: "failed"; readonly failure: string };

export interface Claim {
  // The jobs that this runner knows. An older version of the app leaves a new job alone.
  readonly names: ReadonlyArray<string>;
  // Only a step whose limit is at most this.
  readonly fitsMs: number;
  // How many jobs may run at once, in all runners together.
  readonly maxRunning: number;
  readonly now: number;
}

// Where jobs are kept. Each method is one atomic step.
export interface JobStoreContract {
  // Adds the jobs whose name and cause are new.
  readonly add: (jobs: ReadonlyArray<NewJob>) => Effect.Effect<void>;
  readonly find: (id: PublicId) => Effect.Effect<Option.Option<JobView>>;
  // Takes the job that is due longest, and counts one more try of its step. Of two runners at once, one
  // gets it.
  readonly claim: (claim: Claim) => Effect.Effect<Option.Option<Held>>;
  // False, and nothing changes, when another runner took the job over.
  readonly record: (held: Held, move: JobMove, now: number) => Effect.Effect<boolean>;
  // Removes the jobs that ended before this time.
  readonly purge: (endedBefore: number) => Effect.Effect<void>;
}

export class JobStore extends Context.Service<JobStore, JobStoreContract>()("JobStore") {}
