import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { cloudflareTracingContract } from "../contracts/cloudflare-tracing.ts";
import { spansOfRequest, startTraced, type Traced } from "../support/cloudflare-traces.ts";
import { openTracedPostgres } from "../support/postgres-traced.ts";

let database: Awaited<ReturnType<typeof openTracedPostgres>>;
let traced: Traced;

beforeAll(async () => {
  database = await openTracedPostgres();
  traced = await startTraced("database/postgres/cloudflare/composition.ts", {
    type: "hyperdrive",
    id: "traced",
    dev: { connectionString: database.app },
  });
}, 60_000);

afterAll(async () => {
  await traced.miniflare.dispose();
  await database.dispose();
});

cloudflareTracingContract(() => traced);

it("shows which statement was slow and failed", async () => {
  await database.refuseClaims();

  const { requestId } = await traced.ask("hello");
  const { spans } = await spansOfRequest(traced, requestId);
  const [statement, ...others] = spans.filter(({ attributes }) => "db.query.text" in attributes);

  expect(others).toEqual([]);
  // The code that Postgres gives to RAISE EXCEPTION.
  expect(statement).toMatchObject({
    error: "P0001",
    attributes: { "db.system.name": "postgresql" },
  });
  expect(statement?.duration).toBeGreaterThanOrEqual(200);
});
