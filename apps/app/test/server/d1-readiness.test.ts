import { afterAll, afterEach, beforeAll, expect, it, vi } from "vite-plus/test";

import { liveServices } from "../../database/d1/composition.ts";
import { openLocalD1 } from "../../database/d1/local.ts";
import { newestMigration } from "../../database/d1/migrations.ts";
import { createApp } from "../../src/server/app/app.ts";
import { createD1 } from "../support/d1.ts";
import { captureEvents } from "../support/logs.ts";
import { testDependencies, testEnv } from "../support/server.ts";

let migrated: Awaited<ReturnType<typeof createD1>>;
let empty: Awaited<ReturnType<typeof openLocalD1>>;

beforeAll(async () => {
  [migrated, empty] = await Promise.all([createD1(), openLocalD1("empty")]);
}, 30_000);

afterAll(async () => {
  await Promise.all([migrated.dispose(), empty.dispose()]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const ready = async (db: D1Database, newest: string) => {
  const events = captureEvents();

  const app = createApp({
    ...testDependencies(),
    services: () => liveServices({ DB: db }),
    newestMigration: newest,
  });

  const { status } = await app.request("/api/health/ready", {}, testEnv());

  return [status, events.last().database];
};

it("is ready when the newest migration ran, and also when the database is ahead", async () => {
  expect(await ready(migrated.db, newestMigration())).toEqual([200, "ready"]);
  expect(await ready(migrated.db, "0001_init.sql")).toEqual([200, "ready"]);
});

it("is not ready on a database that is behind or empty", async () => {
  expect(await ready(migrated.db, "9999_next.sql")).toEqual([503, "schema-behind"]);
  expect(await ready(empty.db, newestMigration())).toEqual([503, "schema-behind"]);
});
