import type { PublicId } from "../../../foundation/ids.ts";
import { causesOf } from "../internal/moves.ts";
import { insertJob, type JobRows, letGo, putOnHold } from "../internal/stores/memory.ts";
import type { NewJob, Series } from "../store.ts";

export type { JobRows };

// Adds a job in the step of the change that causes it. Call it only after the change took effect. The same
// job and cause start once: a second one adds nothing.
export const startJob = (rows: JobRows, job: NewJob): void => insertJob(rows, job);

// Adds the next job of a series, only when every earlier one failed for good and there may be one more.
export const startJobAgain = (rows: JobRows, job: NewJob, { series, atMost }: Series): void => {
  const [from, to] = causesOf(series);

  const earlier = [...rows.values()].filter(
    ({ name, cause }) => name === job.name && cause >= from && cause < to,
  );

  if (earlier.length < atMost && earlier.every(({ status }) => status === "failed")) {
    insertJob(rows, job);
  }
};

// The job waits from now on. One that failed stays failed, and keeps the hold. One that is done stays as it is.
export const holdJob = (rows: JobRows, id: PublicId, now: number): void => putOnHold(rows, id, now);

// Lets a job that was on hold go on, with all of its tries. A runner that went silent loses it.
// One that failed only loses the hold.
export const releaseJob = (rows: JobRows, id: PublicId, now: number): void => letGo(rows, id, now);
