import { Context, type Effect, type Option } from "effect";

import type { PublicId } from "../../foundation/ids.ts";
import type { JobStatus, JobView } from "./jobs.ts";

// Times are Unix milliseconds, and `input` is JSON.
export interface NewJob {
  readonly id: PublicId;
  readonly name: string;
  readonly cause: string;
  readonly input: string;
  readonly steps: ReadonlyArray<{ readonly name: string; readonly timeoutMs: number }>;
  readonly now: number;
}

// The cause of each job is `<series>/<its own part>`.
export interface Series {
  readonly series: string;
  // Counts for as long as the jobs that ended are kept.
  readonly atMost: number;
}

// One runner holds it until its lease ends.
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
  // As JSON.
  readonly made: ReadonlyMap<string, string>;
}

export type JobMove =
  | { readonly to: "next"; readonly output: string }
  | { readonly to: "done" }
  | { readonly to: "retry"; readonly at: number }
  // The step did not start here, so this try does not count.
  | { readonly to: "back"; readonly at: number }
  | { readonly to: "failed"; readonly failure: string };

// For a person. Never the input or an output.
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

// "kept": the other service still knows the key of the first try. "new": the first try is cleared,
// because the runner would refuse a step that old.
export type AgainWindow = "kept" | "new";

// The window is what the person said yes to.
export interface Seen extends Pick<Looked, "id" | "step" | "firstTriedAt" | "failedAt"> {
  readonly window: AgainWindow;
}

export interface Claim {
  // An older release leaves a new job alone.
  readonly names: ReadonlyArray<string>;
  readonly fitsMs: number;
  // In all runners together.
  readonly maxRunning: number;
  readonly now: number;
  // Also a job of any other name that was due before this time, so that none waits for ever.
  readonly anyDueBefore: number;
}

// Each method is one atomic step.
export interface JobStoreContract {
  // Only the jobs whose name and cause are new.
  readonly add: (jobs: ReadonlyArray<NewJob>) => Effect.Effect<void>;
  readonly find: (id: PublicId) => Effect.Effect<Option.Option<JobView>>;
  // The job that is due longest, with one more try of its step counted. Of two runners at once, one
  // gets it.
  readonly claim: (claim: Claim) => Effect.Effect<Option.Option<Held>>;
  // False, and nothing changes, when another runner took the job over. A result that comes after the lease
  // still counts when nobody did.
  readonly record: (held: Held, move: JobMove, now: number) => Effect.Effect<boolean>;
  readonly look: (id: PublicId) => Effect.Effect<Option.Option<Looked>>;
  // False, and the job stays failed, when it is not as it was seen or is on hold.
  readonly runAgain: (seen: Seen, now: number) => Effect.Effect<boolean>;
  readonly purge: (endedBefore: number) => Effect.Effect<void>;
}

export class JobStore extends Context.Service<JobStore, JobStoreContract>()("JobStore") {}
