// Jobs: work that runs after the answer, one step at a time, and survives a crash.
import { Context, type Effect, Schema } from "effect";

import { PublicId } from "../../foundation/ids.ts";
import { action } from "../action/action.ts";
import { bindJob, type JobServices, type ReadyJob, type StepRuns } from "./internal/bind.ts";
import { addable, declareJob, type OnlyKnown } from "./internal/declare.ts";
import { runDue } from "./internal/run.ts";
import { type JobMove, JobStore, type NewJob } from "./store.ts";

export const JobStatus = Schema.Literals(["waiting", "running", "done", "failed"]);

export type JobStatus = typeof JobStatus.Type;

// Every move there is, and the database refuses any other. From running to running, another runner
// takes over a silent one. From failed to waiting, a person runs the job again, and never one on hold.
export const JOB_MOVES: Readonly<Record<JobStatus, ReadonlyArray<JobStatus>>> = {
  waiting: ["running"],
  running: ["running", "waiting", "done", "failed"],
  done: [],
  failed: ["waiting"],
};

export interface Step {
  // What the step hands to the later ones, at most 64 KB of JSON. Schema.Null when there is nothing.
  readonly output: Schema.ConstraintCodec<unknown, Schema.Json>;
  // The step is cut off then, which counts as a failed try. At most 10 minutes. On
  // Cloudflare, a step with a limit above 25 seconds starts up to a minute late.
  readonly timeoutMs: number;
}

export interface Job {
  // verb_noun, such as make_report. Saved jobs run by this name, so a job that changes its steps gets a
  // new name, and the old one stays until its last row ended.
  readonly name: string;
  // One plain sentence for a reader who does not know the code.
  readonly does: string;
  readonly input: Schema.ConstraintCodec<object, Schema.Json>;
  // In the order that they run.
  readonly steps: Readonly<Record<string, Step>>;
  // Set for a job that starts itself, once in each period of this many minutes. It takes no input, so
  // give it noInput.
  readonly everyMinutes?: number;
}

// Checks the types of a job, and adds it to the list that the app must be able to run.
export const job = <const J extends Job>(declared: J & OnlyKnown<J>): J => declareJob(declared);

export { declaredJobs } from "./internal/declare.ts";

// Why a step did not finish. Anything else that breaks in a step is tried again too. A code has small
// letters and dashes, and anyone with the ID of the job can read it.
export { StepFailed } from "./internal/step-failed.ts";

export interface StepCall<J extends Job> {
  readonly jobId: PublicId;
  readonly input: J["input"]["Type"];
  // The output of an earlier step.
  readonly made: <K extends keyof J["steps"]>(step: K) => J["steps"][K]["output"]["Type"];
  // The same on every try. Give it to another service as its idempotency key.
  readonly key: string;
  // Ends at the limit of the step, or when the host stops. Give it to every call to another service.
  readonly signal: AbortSignal;
  // Puts one code on the log line of this try, for what somebody should see though nothing failed.
  readonly note: (code: string) => void;
}

export type { ReadyJob } from "./internal/bind.ts";

// Joins a job to the functions of its steps. It does not compile when one is missing or returns the
// wrong output. A step can run more than once, so its second run must do no harm.
export const implementJob = <J extends Job, Rs extends StepRuns<J>>(
  declared: J,
  runs: Rs,
): ReadyJob<JobServices<Rs>> => bindJob(declared, runs);

// What a caller may see. `step` is the one that it waits on, works on or failed at.
export const JobView = Schema.Struct({
  id: PublicId,
  status: JobStatus,
  step: Schema.NullOr(Schema.String),
  // A code, such as mail-refused, when it failed.
  failure: Schema.NullOr(Schema.String),
});

export type JobView = typeof JobView.Type;

export const actions = {
  readJob: action({
    name: "read_job",
    does: "Show how far a job got, to anyone who has its ID.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: JobView,
    refuses: ["not-found"],
  }),
};

export type { NewJob, Series } from "./store.ts";

// A job for `startJob`, which adds it in the same atomic step as the change that causes it. The same job
// and cause start once, so take a cause that names the change, such as its idempotency key.
export const newJob = <J extends Job>(
  declared: J,
  input: J["input"]["Type"],
  start: { readonly cause: string; readonly now: number },
): NewJob => addable(declared, input, start);

// The one part of jobs that a host owns. Ask for a run after a change that started a job, so that it does
// not wait for the schedule. A call may get lost, and the schedule then finds the job.
export interface JobWakeContract {
  readonly soon: Effect.Effect<void>;
}

export class JobWake extends Context.Service<JobWake, JobWakeContract>()("JobWake") {}

// How one step ended, for the log. Never its input or its output.
export interface StepEnd {
  readonly job: string;
  readonly step: string;
  // The start of the ID: enough to find the job, and too little to read it.
  readonly ref: string;
  readonly tries: number;
  readonly outcome: JobMove["to"] | "taken-over";
  readonly code: string | null;
  // The name of an unexpected error.
  readonly error: string | null;
  // What the step noted, such as second-payment.
  readonly note: string | null;
  readonly durationMs: number;
}

export interface Budget {
  // A step starts only when its limit fits in the time that is left.
  readonly forMs: number;
  readonly atOnce: number;
  // How many steps in all.
  readonly atMost: number;
  readonly maxRunning: number;
  // Once it ends, no other step starts, and those that run go on.
  readonly closing?: AbortSignal | undefined;
  readonly tell: (end: StepEnd) => void;
}

// Runs what is due, until nothing is or the budget is used. The only thing that moves a job.
export const runDueJobs = <R>(
  ready: ReadonlyArray<ReadyJob<R>>,
  budget: Budget,
): Effect.Effect<void, never, R | JobStore> =>
  JobStore.use((store) => runDue(store, ready, budget));
