import type { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { timestamp } from "../../../foundation/postgres.ts";
import { causesOf } from "../internal/moves.ts";
import { insertJob, SERIES_LOCK } from "../internal/stores/postgres.ts";
import type { NewJob, Series } from "../store.ts";

// Adds a job in the transaction of the change that causes it. `change` finds the row that the change
// wrote, such as SELECT 1 FROM orders WHERE id = <the new ID>. If it finds nothing, no job is added.
export const startJob = (
  sql: SqlClient,
  job: NewJob,
  change: Statement<object>,
): Statement<object> => insertJob(sql, job, change);

// Adds the next job of a series, only when every earlier one failed for good and there may be one more.
export const startJobAgain = (
  sql: SqlClient,
  job: NewJob,
  { series, atMost }: Series,
): ReadonlyArray<Statement<object>> => {
  const [from, to] = causesOf(series);

  const add = insertJob(
    sql,
    job,
    sql`SELECT 1 FROM (
          SELECT count(*) AS made, count(*) FILTER (WHERE status <> 'failed') AS others
          FROM jobs WHERE name = ${job.name} AND cause >= ${from} AND cause < ${to}) AS earlier
        WHERE made < ${atMost} AND others = 0`,
  );

  // Until the end of this short transaction. Without it, two calls would both find no other job.
  return [sql`SELECT pg_advisory_xact_lock(${SERIES_LOCK})`, add];
};

// In the transaction of a change, the job waits from now on: no runner takes it, and it uses up no try. A
// step that runs already ends, and the next one waits. `change` finds the ID of the job. One that ended stays
// as it is.
export const holdJob = (
  sql: SqlClient,
  change: Statement<object>,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE jobs SET held = true WHERE status IN ('waiting', 'running') AND id IN (${change})`,
];

// Lets a job that was on hold go on where it stopped, with all the tries of that step. When its runner went
// silent, that one try still counts, because the runner may answer late.
export const releaseJob = (
  sql: SqlClient,
  change: Statement<object>,
  now: number,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE job_steps SET
        tries = CASE WHEN jobs.status = 'waiting' THEN 0 ELSE least(tries, 1) END,
        first_tried_at = CASE WHEN jobs.status = 'waiting' OR tries = 0 THEN NULL
          ELSE ${timestamp(now)}::timestamptz END
      FROM jobs
      WHERE jobs.id = job_steps.job_id AND output IS NULL AND jobs.held
        AND (jobs.status = 'waiting' OR jobs.lease_until <= ${timestamp(now)})
        AND jobs.id IN (${change})`,
  sql`UPDATE jobs SET held = false,
        run_after = CASE WHEN status = 'waiting' THEN ${timestamp(now)}::timestamptz ELSE run_after END
      WHERE held AND id IN (${change})`,
];
