import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/d1.ts";
import { jobDatabaseContract } from "../contracts/job-database.ts";
import { decodeHoldRow, jobHoldContract } from "../contracts/job-hold.ts";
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

const jobWith = (id: string) => ({ find: "SELECT ?", values: [id] });

const inBatch = async (statements: ReadonlyArray<D1PreparedStatement>) => {
  await database.db.batch([...statements]);
};

jobHoldContract(() => d1JobStore(database.db), {
  hold: (id) => inBatch(holdJob(database.db, jobWith(id))),
  letGo: (id, now) => inBatch(releaseJob(database.db, jobWith(id), now)),
  read: async (id) =>
    decodeHoldRow(
      await database.db
        .prepare(
          `SELECT status, held, lease_until AS leaseUntil, tries,
             first_tried_at AS firstTriedAt
           FROM jobs JOIN job_steps ON job_id = id AND position = step WHERE id = ?1`,
        )
        .bind(id)
        .first(),
    ),
});
