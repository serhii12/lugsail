import { insertJob } from "../internal/stores/d1.ts";
import type { NewJob } from "../store.ts";

// Adds a job in the batch of the change that causes it. Put these right after the statement that makes
// the change. If that one changed no row, no job is added.
export const startJob = (db: D1Database, job: NewJob): ReadonlyArray<D1PreparedStatement> =>
  insertJob(db, job, "changes() > 0");
