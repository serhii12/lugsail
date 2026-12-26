import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { cloudflareTracingContract } from "../contracts/cloudflare-tracing.ts";
import { tracingContract } from "../contracts/tracing.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";
import { spansOfRequest, startTraced, type Traced } from "../support/traces.ts";

const openDatabase = async () => {
  const database = await createPostgres();

  return {
    ...database,
    services: () => liveServices({ DB: { connectionString: database.app } }),
    refuseClaims: () =>
      asSuperuser(database.superuser, [
        `CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           PERFORM pg_sleep(0.2);
           RAISE EXCEPTION 'refused %', NEW.request_key;
         END $$`,
        "CREATE TRIGGER refuse BEFORE INSERT ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION refuse()",
      ]),
  };
};

let anyHost: Awaited<ReturnType<typeof openDatabase>>;
let onCloudflare: Awaited<ReturnType<typeof openDatabase>>;
let traced: Traced;

beforeAll(async () => {
  [anyHost, onCloudflare] = await Promise.all([openDatabase(), openDatabase()]);
  traced = await startTraced("database/postgres/composition.ts", {
    type: "hyperdrive",
    id: "traced",
    dev: { connectionString: onCloudflare.app },
  });
}, 60_000);

afterAll(async () => {
  await traced.miniflare.dispose();
  await Promise.all([anyHost.dispose(), onCloudflare.dispose()]);
});

tracingContract(() => anyHost);

cloudflareTracingContract(() => traced);

it("shows which statement was slow and failed", async () => {
  await onCloudflare.refuseClaims();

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
