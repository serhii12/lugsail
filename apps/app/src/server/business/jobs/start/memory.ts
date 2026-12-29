import type { PublicId } from "../../../foundation/ids.ts";
import { causesOf } from "../internal/moves.ts";
import { insertJob, type JobRows, letGo, putOnHold } from "../internal/stores/memory.ts";
import type { NewJob, Series } from "../store.ts";

export type { JobRows };

// Call it only after the change took effect. The same job and cause start once.
export const startJob = (rows: JobRows, job: NewJob): void => insertJob(rows, job);

// Only when every earlier one failed for good and there may be one more.
export const startJobAgain = (rows: JobRows, job: NewJob, { series, atMost }: Series): void => {
  const [from, to] = causesOf(series);

  const earlier = [...rows.values()].filter(
    ({ name, cause }) => name === job.name && cause >= from && cause < to,
  );

  if (earlier.length < atMost && earlier.every(({ status }) => status === "failed")) {
    insertJob(rows, job);
  }
};

// False while another one of the series waits or runs.
export const startJobAlone = (rows: JobRows, job: NewJob, series: string): boolean => {
  const [from, to] = causesOf(series);

  const isActive = [...rows.values()].some(
    ({ name, cause, status }) =>
      name === job.name &&
      cause >= from &&
      cause < to &&
      (status === "waiting" || status === "running"),
  );

  if (!isActive) {
    insertJob(rows, job);
  }

  return !isActive;
};

// One that failed keeps the hold. One that is done stays as it is.
export const holdJob = (rows: JobRows, id: PublicId, now: number): void => putOnHold(rows, id, now);

// Goes on with all of its tries. A runner that went silent loses it.
export const releaseJob = (rows: JobRows, id: PublicId, now: number): void => letGo(rows, id, now);
