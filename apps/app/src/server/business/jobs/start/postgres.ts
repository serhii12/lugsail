import type { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { insertJob } from "../internal/stores/postgres.ts";
import type { NewJob } from "../store.ts";

// Adds a job in the transaction of the change that causes it. `change` finds the row that the change
// wrote, such as SELECT 1 FROM orders WHERE id = <the new ID>. If it finds nothing, no job is added.
export const startJob = (
  sql: SqlClient,
  job: NewJob,
  change: Statement<object>,
): Statement<object> => insertJob(sql, job, change);
