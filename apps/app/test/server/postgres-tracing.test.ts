import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { cloudflareTracingContract } from "../contracts/cloudflare-tracing.ts";
import { tracingContract } from "../contracts/tracing.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";
import { spansOfRequest, startTraced, type Traced } from "../support/traces.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;
let traced: Traced;

beforeAll(async () => {
  database = await createPostgres();
  traced = await startTraced("database/postgres/composition.ts", {
    type: "hyperdrive",
    id: "traced",
    dev: { connectionString: database.app },
  });
}, 60_000);

afterAll(async () => {
  await traced.miniflare.dispose();
  await database.dispose();
});

tracingContract(() => () => liveServices({ DB: { connectionString: database.app } }));

cloudflareTracingContract(() => traced);

it("shows which statement was slow and failed, and not the values in its error", async () => {
  await asSuperuser(database.superuser, [
    `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       PERFORM pg_sleep(0.2);
       RAISE EXCEPTION 'refused %', NEW.request_key;
     END $$`,
    "CREATE TRIGGER refuse BEFORE INSERT ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION refuse()",
  ]);

  const key = crypto.randomUUID();
  const { requestId } = await traced.ask("hello", { key });
  const { spans } = await spansOfRequest(traced, requestId);
  const statements = spans.filter(({ attributes }) => "db.query.text" in attributes);

  // The code that Postgres gives to RAISE EXCEPTION.
  expect(statements).toMatchObject([
    { error: "P0001", attributes: { "db.system.name": "postgresql" } },
  ]);
  expect(statements[0]?.duration).toBeGreaterThanOrEqual(200);
  expect(JSON.stringify(spans)).not.toContain(key);
});
