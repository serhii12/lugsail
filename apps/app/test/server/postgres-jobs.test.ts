import { Effect, Layer, ManagedRuntime } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterAll, beforeAll } from "vite-plus/test";

import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { postgresReportStore, REPORTS_TABLE } from "../support/postgres-reports.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

// One connection for all of them, because each new one costs time. It opens at the first statement.
const superuser = ManagedRuntime.make(
  Layer.unwrap(Effect.sync(() => Layer.orDie(postgresClient(database.superuser)))),
);

beforeAll(async () => {
  database = await createPostgres();
  await asSuperuser(database.owner, REPORTS_TABLE);
});

afterAll(async () => {
  await superuser.dispose();
  await database.dispose();
});

const client = () => Layer.orDie(postgresClient(database.app));

reportsContract(() =>
  Layer.merge(postgresJobStore, postgresReportStore).pipe(Layer.provide(client())),
);

jobStoreContract(() => postgresJobStore.pipe(Layer.provide(client())), {
  run: (statement) => superuser.runPromise(SqlClient.use((sql) => sql.unsafe(statement))),
  now: "now()",
  runner: "gen_random_uuid()",
});
