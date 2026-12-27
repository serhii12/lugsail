// Where jobs are kept, for the runner and the database adapters. A feature needs only jobs.ts.
import { Context, type Effect, type Option } from "effect";

import type { PublicId } from "../../foundation/ids.ts";
import type { JobStatus, JobView } from "./jobs.ts";

// A job to add. Times are Unix milliseconds, and `input` is JSON.
export interface NewJob {
  readonly id: PublicId;
  readonly name: string;
  readonly cause: string;
  readonly input: string;
  readonly steps: ReadonlyArray<{ readonly name: string; readonly timeoutMs: number }>;
  readonly now: number;
}

// Jobs that ask the same thing again. The cause of each is `<series>/<its own part>`.
export interface Series {
  readonly series: string;
  // How many there may ever be, for as long as the jobs that ended are kept.
  readonly atMost: number;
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
  // The step did not start here, so this try does not count.
  | { readonly to: "back"; readonly at: number }
  | { readonly to: "failed"; readonly failure: string };

// What a person must see of a job before they run it again. Never its input or an output.
export interface Looked {
  readonly id: PublicId;
  readonly name: string;
  readonly status: JobStatus;
  readonly held: boolean;
  // The one that it waits on, works on or failed at.
  readonly step: string;
  readonly failedAt: number | null;
  // Null when the step starts new.
  readonly firstTriedAt: number | null;
}

// "kept": the first try of the step stays, because the other service still knows its key. "new": it is
// cleared, because the runner would refuse a step that old.
export type AgainWindow = "kept" | "new";

// A failed job as a person saw it, and the window that they said yes to.
export interface Seen extends Pick<Looked, "id" | "step" | "firstTriedAt" | "failedAt"> {
  readonly window: AgainWindow;
}

export interface Claim {
  // The jobs that this runner knows. An older release leaves a new job alone.
  readonly names: ReadonlyArray<string>;
  // Only a step whose limit is at most this.
  readonly fitsMs: number;
  // How many jobs may run at once, in all runners together.
  readonly maxRunning: number;
  readonly now: number;
  // Also a job of any other name that was due before this time, so that none waits for ever.
  readonly anyDueBefore: number;
}

// Where jobs are kept. Each method is one atomic step.
export interface JobStoreContract {
  // Adds the jobs whose name and cause are new.
  readonly add: (jobs: ReadonlyArray<NewJob>) => Effect.Effect<void>;
  readonly find: (id: PublicId) => Effect.Effect<Option.Option<JobView>>;
  // Takes the job that is due longest, and counts one more try of its step. Of two runners at once, one
  // gets it.
  readonly claim: (claim: Claim) => Effect.Effect<Option.Option<Held>>;
  // False, and nothing changes, when another runner took the job over. A result that comes after the lease
  // still counts when nobody did.
  readonly record: (held: Held, move: JobMove, now: number) => Effect.Effect<boolean>;
  readonly look: (id: PublicId) => Effect.Effect<Option.Option<Looked>>;
  // Lets a failed job go on at the step where it failed, with all the tries of that step. False, and the job
  // stays failed, when it is not as it was seen or is on hold.
  readonly runAgain: (seen: Seen, now: number) => Effect.Effect<boolean>;
  // Removes the jobs that ended before this time.
  readonly purge: (endedBefore: number) => Effect.Effect<void>;
}

export class JobStore extends Context.Service<JobStore, JobStoreContract>()("JobStore") {}
