import type { JobStatus } from "../jobs.ts";
import type { Held, JobMove } from "../store.ts";

// How long a runner may be silent after the limit of its step.
export const LEASE_MARGIN_MS = 30_000;

// Where a job is, with its hold and its lease. It is worked out from the row, and never saved.
export type JobState =
  | "waiting"
  | "on-hold"
  | "running"
  | "running-on-hold"
  // The runner went silent. Another one may take the job, unless it is on hold.
  | "lease-over"
  | "lease-over-on-hold"
  | "done"
  | "failed"
  // Its order is refunded or disputed, so whoever runs a failed job again must leave this one alone.
  | "failed-on-hold";

export type JobEvent =
  | "claim"
  // The payment is held, and the money is there again.
  | "put-on-hold"
  | "let-go"
  // Time passes, and nothing is written.
  | "lease-ran-out"
  // The job goes on, with the same step or the next.
  | "step-ended"
  | "job-done"
  | "job-failed"
  // By a person, with the command of hosting/operator.ts.
  | "run-again";

const ENDS = { "step-ended": "waiting", "job-done": "done", "job-failed": "failed" } as const;

// Only a job that is done drops the hold, because nothing of it can run any more.
const ENDS_ON_HOLD = {
  ...ENDS,
  "step-ended": "on-hold",
  "job-failed": "failed-on-hold",
} as const;

// What each event does to a job. One that is not listed changes nothing. A database says the same
// in the conditions of its SQL, so that it decides between two writers at once. test/contracts/job-hold.ts
// compares every store with this table.
export const HOLD_MOVES: Readonly<Record<JobState, Readonly<Partial<Record<JobEvent, JobState>>>>> =
  {
    waiting: { claim: "running", "put-on-hold": "on-hold" },
    "on-hold": { "let-go": "waiting" },
    running: { "put-on-hold": "running-on-hold", "lease-ran-out": "lease-over", ...ENDS },
    "running-on-hold": {
      "let-go": "running",
      "lease-ran-out": "lease-over-on-hold",
      ...ENDS_ON_HOLD,
    },
    "lease-over": { claim: "running", "put-on-hold": "lease-over-on-hold", ...ENDS },
    // A let-go takes the job from the silent runner, as another runner would. A late answer changes nothing.
    "lease-over-on-hold": { "let-go": "waiting", ...ENDS_ON_HOLD },
    done: {},
    failed: { "put-on-hold": "failed-on-hold", "run-again": "waiting" },
    // It stays failed. A let-go starts nothing, and nobody runs it again before one.
    "failed-on-hold": { "let-go": "failed" },
  };

export interface HoldRow {
  readonly status: JobStatus;
  readonly held: boolean;
  // Counts only while the job runs.
  readonly leaseUntil: number | null;
}

export const stateOf = ({ status, held, leaseUntil }: HoldRow, now: number): JobState => {
  if (status === "waiting") {
    return held ? "on-hold" : "waiting";
  }

  if (status === "failed") {
    return held ? "failed-on-hold" : "failed";
  }

  if (status === "done") {
    return status;
  }

  const isOver = leaseUntil !== null && leaseUntil <= now;

  if (held) {
    return isOver ? "lease-over-on-hold" : "running-on-hold";
  }

  return isOver ? "lease-over" : "running";
};

export interface Change {
  readonly status: JobStatus;
  // How many steps the job goes on.
  readonly ahead: 0 | 1;
  // Null keeps the time that is there.
  readonly runAfter: number | null;
  // How many tries of the step to take off.
  readonly uncounted: 0 | 1;
  readonly output: string | null;
  readonly failure: string | null;
  readonly finishedAt: number | null;
}

const NOTHING = {
  ahead: 0,
  runAfter: null,
  uncounted: 0,
  output: null,
  failure: null,
  finishedAt: null,
} as const;

// The one place that says what each move writes.
export const changeFor = (move: JobMove, now: number): Change => {
  if (move.to === "next") {
    return { ...NOTHING, status: "waiting", ahead: 1, runAfter: now, output: move.output };
  }

  if (move.to === "retry" || move.to === "back") {
    return {
      ...NOTHING,
      status: "waiting",
      runAfter: move.at,
      uncounted: move.to === "back" ? 1 : 0,
    };
  }

  return move.to === "done"
    ? { ...NOTHING, status: "done", finishedAt: now }
    : { ...NOTHING, status: "failed", failure: move.failure, finishedAt: now };
};

// The causes of a series, from the first text to just before the second. "0" comes right after "/".
export const causesOf = (series: string) => [`${series}/`, `${series}0`] as const;

export const madeFrom = (
  outputs: ReadonlyArray<{ readonly name: string; readonly output: string }>,
): Held["made"] => new Map(outputs.map(({ name, output }) => [name, output]));
