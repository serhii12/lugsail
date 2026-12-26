import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import type { JobStatus } from "../../src/server/business/jobs/jobs.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { d1ReportStore, REPORTS_TABLES } from "../support/d1-reports.ts";
import { createD1 } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
  await applyMigrations(database.db, [
    ...migrationFiles(),
    { name: "9001_reports.sql", sql: REPORTS_TABLES },
  ]);
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

// With the columns that go with each status, so that only the move itself can be wrong.
const SET: Record<JobStatus, string> = {
  waiting: "runner = NULL, lease_until = NULL, failure = NULL, finished_at = NULL",
  running: "runner = hex(randomblob(8)), lease_until = 1, failure = NULL, finished_at = NULL",
  done: "runner = NULL, lease_until = NULL, failure = NULL, finished_at = 1",
  failed: "runner = NULL, lease_until = NULL, failure = 'x', finished_at = 1",
};

reportsContract(() => Layer.merge(d1JobStore(database.db), d1ReportStore(database.db)));

jobStoreContract(
  () => d1JobStore(database.db),
  () => async (id, status) => {
    await database.db
      .prepare(`UPDATE jobs SET status = ?2, ${SET[status]} WHERE id = ?1`)
      .bind(id, status)
      .run();
  },
);
