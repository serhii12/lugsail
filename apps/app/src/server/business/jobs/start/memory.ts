import type { PublicId } from "../../../foundation/ids.ts";
import { insertJob, type JobRows, letGo, putOnHold } from "../internal/stores/memory.ts";
import type { NewJob } from "../store.ts";

export type { JobRows };

// Adds a job in the step of the change that causes it. Call it only after the change took effect. The same
// job and cause start once: a second one adds nothing.
export const startJob = (rows: JobRows, job: NewJob): void => insertJob(rows, job);

// The job waits from now on. One that ended stays as it is.
export const holdJob = (rows: JobRows, id: PublicId, now: number): void => putOnHold(rows, id, now);

// Lets a job that was on hold go on, with all of its tries but one that may still answer.
export const releaseJob = (rows: JobRows, id: PublicId, now: number): void => letGo(rows, id, now);
