import { Layer } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import type { JobStatus } from "../../src/server/business/jobs/jobs.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

// With the columns that go with each status, so that only the move itself can be wrong.
const SET: Record<JobStatus, string> = {
  waiting: "runner = NULL, lease_until = NULL, failure = NULL, finished_at = NULL",
  running: "runner = gen_random_uuid(), lease_until = now(), failure = NULL, finished_at = NULL",
  done: "runner = NULL, lease_until = NULL, failure = NULL, finished_at = now()",
  failed: "runner = NULL, lease_until = NULL, failure = 'x', finished_at = now()",
};

jobStoreContract(
  () => postgresJobStore.pipe(Layer.provide(Layer.orDie(postgresClient(database.app)))),
  () => (id, status) =>
    asSuperuser(database.superuser, [
      `UPDATE jobs SET status = '${status}', ${SET[status]} WHERE id = '${id}'`,
    ]),
);
