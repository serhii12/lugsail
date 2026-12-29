import type { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { timestamp } from "../../../foundation/postgres.ts";
import { causesOf } from "../internal/moves.ts";
import { insertJob, SERIES_LOCK } from "../internal/stores/postgres.ts";
import type { NewJob, Series } from "../store.ts";

// Put it in the transaction of the change. If `change` finds no row, no job is added.
export const startJob = (
  sql: SqlClient,
  job: NewJob,
  change: Statement<object>,
): Statement<object> => insertJob(sql, job, change);

// Only when every earlier one failed for good and there may be one more.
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

  // Without it, two calls would both find no other job.
  return [sql`SELECT pg_advisory_xact_lock(${SERIES_LOCK})`, add];
};

// The last statement gives a row when it added the job. It adds none while another one of the series
// waits or runs.
export const startJobAlone = (
  sql: SqlClient,
  job: NewJob,
  series: string,
): ReadonlyArray<Statement<object>> => {
  const [from, to] = causesOf(series);

  const add = insertJob(
    sql,
    job,
    sql`SELECT 1 WHERE NOT EXISTS (
          SELECT 1 FROM jobs WHERE name = ${job.name} AND cause >= ${from} AND cause < ${to}
            AND status IN ('waiting', 'running'))`,
  );

  // Without it, two calls would both find no other job.
  return [sql`SELECT pg_advisory_xact_lock(${SERIES_LOCK})`, sql`${add} RETURNING 1 AS added`];
};

// A step that runs already ends, and the next one waits. One that failed keeps the hold. One that
// is done stays as it is. `change` finds the ID of the job.
export const holdJob = (
  sql: SqlClient,
  change: Statement<object>,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE jobs SET held = true WHERE status IN ('waiting', 'running', 'failed') AND id IN (${change})`,
];

// Goes on where it stopped, with all the tries of that step. A job whose lease is over is taken
// from its runner, and a late answer changes nothing.
export const releaseJob = (
  sql: SqlClient,
  change: Statement<object>,
  now: number,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE jobs SET status = 'waiting', runner = NULL, lease_until = NULL
      WHERE held AND status = 'running' AND lease_until <= ${timestamp(now)} AND id IN (${change})`,
  // The job before its steps, as every other statement does. Two that take them in another order would each
  // wait for the other.
  sql`WITH let_go AS (
        UPDATE jobs SET held = false,
          run_after = CASE WHEN status = 'waiting' THEN ${timestamp(now)}::timestamptz ELSE run_after END
        WHERE held AND id IN (${change}) RETURNING id, status)
      UPDATE job_steps SET tries = 0, first_tried_at = NULL
      FROM let_go WHERE job_id = let_go.id AND let_go.status = 'waiting' AND output IS NULL`,
];
