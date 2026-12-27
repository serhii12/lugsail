import { afterAll, beforeAll } from "vite-plus/test";

import { tracingContract } from "../contracts/tracing.ts";
import { openTracedPostgres } from "../support/postgres-traced.ts";

let database: Awaited<ReturnType<typeof openTracedPostgres>>;

beforeAll(async () => {
  database = await openTracedPostgres();
});

afterAll(() => database.dispose());

tracingContract(() => database);
