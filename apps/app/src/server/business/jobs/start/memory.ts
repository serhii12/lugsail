import { insertJob, type JobRows } from "../internal/stores/memory.ts";
import type { NewJob } from "../store.ts";

export type { JobRows };

// Adds a job in the step of the change that causes it. Call it only after the change took effect. The same
// job and cause start once: a second one adds nothing.
export const startJob = (rows: JobRows, job: NewJob): void => insertJob(rows, job);
