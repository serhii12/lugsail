import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { jobDatabaseContract } from "../contracts/job-database.ts";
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

reportsContract(() => Layer.merge(d1JobStore(database.db), d1ReportStore(database.db)));

jobStoreContract(() => d1JobStore(database.db));

jobDatabaseContract(() => d1JobStore(database.db), {
  run: async (statement) => (await database.db.prepare(statement).all()).results,
  now: "1",
  runner: "hex(randomblob(8))",
});
