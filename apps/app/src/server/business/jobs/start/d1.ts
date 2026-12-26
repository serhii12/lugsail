import { type Change, insertJob } from "../internal/stores/d1.ts";
import type { NewJob } from "../store.ts";

// Adds a job in the batch of the change that causes it, anywhere after that change. `change` finds the
// row that the change wrote, such as { find: "SELECT 1 FROM orders WHERE id = ?", values: [id] }. If it
// finds nothing, no job is added. A later statement cannot use changes() to ask about the change.
export const startJob = (
  db: D1Database,
  job: NewJob,
  change: Change,
): ReadonlyArray<D1PreparedStatement> => insertJob(db, job, change);
