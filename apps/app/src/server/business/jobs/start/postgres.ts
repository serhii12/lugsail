import type { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { timestamp } from "../../../foundation/postgres.ts";
import { insertJob } from "../internal/stores/postgres.ts";
import type { NewJob } from "../store.ts";

// Adds a job in the transaction of the change that causes it. `change` finds the row that the change
// wrote, such as SELECT 1 FROM orders WHERE id = <the new ID>. If it finds nothing, no job is added.
export const startJob = (
  sql: SqlClient,
  job: NewJob,
  change: Statement<object>,
): Statement<object> => insertJob(sql, job, change);

// In the transaction of a change, the job waits from now on: no runner takes it, and it uses up no try. A
// step that runs already ends, and the next one waits. `change` finds the ID of the job. One that ended stays
// as it is.
export const holdJob = (
  sql: SqlClient,
  change: Statement<object>,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE jobs SET held = true WHERE status IN ('waiting', 'running') AND id IN (${change})`,
];

// Lets a job that was on hold go on where it stopped, with all the tries of that step.
export const releaseJob = (
  sql: SqlClient,
  change: Statement<object>,
  now: number,
): ReadonlyArray<Statement<object>> => [
  sql`UPDATE job_steps SET tries = 0, first_tried_at = NULL
      WHERE output IS NULL AND job_id IN (
        SELECT id FROM jobs WHERE held AND (status = 'waiting' OR lease_until <= ${timestamp(now)})
          AND id IN (${change}))`,
  sql`UPDATE jobs SET held = false,
        run_after = CASE WHEN status = 'waiting' THEN ${timestamp(now)}::timestamptz ELSE run_after END
      WHERE held AND id IN (${change})`,
];
