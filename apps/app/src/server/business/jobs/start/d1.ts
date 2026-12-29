import { causesOf } from "../internal/moves.ts";
import { type Change, insertJob } from "../internal/stores/d1.ts";
import type { NewJob, Series } from "../store.ts";

// Put it in the batch of the change, anywhere after it. If `change` finds no row, no job is added.
// A later statement cannot use changes() to ask about the change.
export const startJob = (
  db: D1Database,
  job: NewJob,
  change: Change,
): ReadonlyArray<D1PreparedStatement> => insertJob(db, job, change);

// Only when every earlier one failed for good and there may be one more.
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

// A step that runs already ends, and the next one waits. One that failed keeps the hold. One that
// is done stays as it is. `change` finds the ID of the job.
export const holdJob = (
  db: D1Database,
  { find, values }: Change,
): ReadonlyArray<D1PreparedStatement> => [
  db
    .prepare(
      `UPDATE jobs SET held = 1 WHERE status IN ('waiting', 'running', 'failed') AND id IN (${find})`,
    )
    .bind(...values),
];

// Goes on where it stopped, with all the tries of that step. A job whose lease is over is taken
// from its runner, and a late answer changes nothing.
export const releaseJob = (
  db: D1Database,
  { find, values }: Change,
  now: number,
): ReadonlyArray<D1PreparedStatement> => [
  db
    .prepare(
      `UPDATE job_steps SET tries = 0, first_tried_at = NULL
       WHERE output IS NULL AND job_id IN (
         SELECT id FROM jobs WHERE held = 1 AND (status = 'waiting' OR lease_until <= ?1)
           AND id IN (${find}))`,
    )
    .bind(now, ...values),
  db
    .prepare(
      `UPDATE jobs SET status = 'waiting', runner = NULL, lease_until = NULL
       WHERE held = 1 AND status = 'running' AND lease_until <= ?1 AND id IN (${find})`,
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
