import { afterAll, afterEach, beforeAll, expect, it, vi } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { openLocalD1 } from "../../database/d1/local.ts";
import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ready = async (db: D1Database) => {
  const events = captureEvents();
  const app = createApp({ ...testDependencies(), services: () => liveServices({ DB: db }) });
  const { status } = await app.request("/api/health/ready", {}, testEnv());

  return [status, events.last().database];
};

it("is ready when the newest migration ran, and also when the database is ahead", async () => {
  expect(await ready(migrated.db)).toEqual([200, "ready"]);

  await applyMigrations(migrated.db, [
    ...migrationFiles(),
    { name: "9999_x.sql", sql: "SELECT 1" },
  ]);

  expect(await ready(migrated.db)).toEqual([200, "ready"]);
});

it("is not ready on a database that is empty or behind", async () => {
  expect(await ready(empty.db)).toEqual([503, "schema-behind"]);

  await applyMigrations(empty.db, migrationFiles().slice(0, -1));

  expect(await ready(empty.db)).toEqual([503, "schema-behind"]);
});

const answering = (first: () => Promise<null>): D1Database =>
  new Proxy(migrated.db, {
    get: () => () => ({ first }),
  });

it("is not ready when the database fails", async () => {
  const failing = answering(() => Promise.reject(new Error("D1_ERROR: internal error")));

  expect(await ready(failing)).toEqual([503, "unreachable"]);
});

it("is not ready, and says so in time, when the database never answers", async () => {
  vi.useFakeTimers();

  const answered = vi.fn<(answer: ReadonlyArray<unknown>) => void>();
  const pending = ready(answering(() => new Promise(() => {}))).then(answered);

  await vi.advanceTimersByTimeAsync(4_000);
  expect(answered).toHaveBeenCalledWith([503, "unreachable"]);
  await pending;
});
