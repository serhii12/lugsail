import { causesOf } from "../internal/moves.ts";
import { type Change, insertJob } from "../internal/stores/d1.ts";
import type { NewJob, Series } from "../store.ts";

// Adds a job in the batch of the change that causes it, anywhere after that change. `change` finds the
// row that the change wrote, such as { find: "SELECT 1 FROM orders WHERE id = ?", values: [id] }. If it
// finds nothing, no job is added. A later statement cannot use changes() to ask about the change.
export const startJob = (
  db: D1Database,
  job: NewJob,
  change: Change,
): ReadonlyArray<D1PreparedStatement> => insertJob(db, job, change);

// Adds the next job of a series, only when every earlier one failed for good and there may be one more.
export const startJobAgain = (
  db: D1Database,
  job: NewJob,
  { series, atMost }: Series,
): ReadonlyArray<D1PreparedStatement> =>
  insertJob(db, job, {
    find: `SELECT 1 FROM (
             SELECT count(*) AS made, count(*) FILTER (WHERE status <> 'failed') AS others
             FROM jobs WHERE name = ? AND cause >= ? AND cause < ?) AS earlier
           WHERE made < ? AND others = 0`,
    values: [job.name, ...causesOf(series), atMost],
  });

// In the batch of a change, the job waits from now on: no runner takes it, and it uses up no try. A step that
// runs already ends, and the next one waits. `change` finds the ID of the job. One that ended stays as it is.
export const holdJob = (
  db: D1Database,
  { find, values }: Change,
): ReadonlyArray<D1PreparedStatement> => [
  db
    .prepare(`UPDATE jobs SET held = 1 WHERE status IN ('waiting', 'running') AND id IN (${find})`)
    .bind(...values),
];

// Lets a job that was on hold go on where it stopped, with all the tries of that step. When its runner went
// silent, that one try still counts, because the runner may answer late.
export const releaseJob = (
  db: D1Database,
  { find, values }: Change,
  now: number,
): ReadonlyArray<D1PreparedStatement> => [
  db
    .prepare(
      `UPDATE job_steps SET
         tries = CASE WHEN jobs.status = 'waiting' THEN 0 ELSE min(tries, 1) END,
         first_tried_at = CASE WHEN jobs.status = 'waiting' OR tries = 0 THEN NULL ELSE ?1 END
       FROM jobs
       WHERE jobs.id = job_steps.job_id AND output IS NULL AND jobs.held = 1
         AND (jobs.status = 'waiting' OR jobs.lease_until <= ?1) AND jobs.id IN (${find})`,
    )
    .bind(now, ...values),
  db
    .prepare(
      `UPDATE jobs SET held = 0,
         run_after = CASE WHEN status = 'waiting' THEN ?1 ELSE run_after END
       WHERE held = 1 AND id IN (${find})`,
    )
    .bind(now, ...values),
];
