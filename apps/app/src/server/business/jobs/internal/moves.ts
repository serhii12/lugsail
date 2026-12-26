import type { JobStatus } from "../jobs.ts";
import type { Held, JobMove } from "../store.ts";

// How long a runner may be silent after the limit of its step.
export const LEASE_MARGIN_MS = 30_000;

export interface Change {
  readonly status: JobStatus;
  // How many steps the job goes on.
  readonly ahead: 0 | 1;
  // Null keeps the time that is there.
  readonly runAfter: number | null;
  readonly output: string | null;
  readonly failure: string | null;
  readonly finishedAt: number | null;
}

const NOTHING = {
  ahead: 0,
  runAfter: null,
  output: null,
  failure: null,
  finishedAt: null,
} as const;

// The one place that says what each move writes.
export const changeFor = (move: JobMove, now: number): Change => {
  if (move.to === "next") {
    return { ...NOTHING, status: "waiting", ahead: 1, runAfter: now, output: move.output };
  }

  if (move.to === "retry") {
    return { ...NOTHING, status: "waiting", runAfter: move.at };
  }

  return move.to === "done"
    ? { ...NOTHING, status: "done", finishedAt: now }
    : { ...NOTHING, status: "failed", failure: move.failure, finishedAt: now };
};

export const madeFrom = (
  outputs: ReadonlyArray<{ readonly name: string; readonly output: string }>,
): Held["made"] => new Map(outputs.map(({ name, output }) => [name, output]));
