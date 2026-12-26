import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import { createApp } from "../../src/server/app/app.ts";
import { createPostgres } from "../support/postgres.ts";
import { testDependencies, testEnv } from "../support/server.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

const role = `lugsail_test_${randomUUID().replaceAll("-", "")}`;

const urlAs = (user: string, password: string): string => {
  const url = new URL(database.superuser);

  [url.username, url.password] = [user, password];

  return url.href;
};

beforeAll(async () => {
  database = await createPostgres();
  await withConnection(database.superuser, (sql) =>
    Effect.andThen(
      sql`CREATE ROLE ${sql(`${role}_bypass`)} LOGIN BYPASSRLS PASSWORD 'test'`,
      Effect.andThen(
        sql`CREATE ROLE ${sql(`${role}_member`)} LOGIN PASSWORD 'test'`,
        sql`GRANT ${sql(`${role}_bypass`)} TO ${sql(`${role}_member`)}`,
      ),
    ),
  );
});

afterAll(async () => {
  await withConnection(
    database.superuser,
    (sql) => sql`DROP ROLE ${sql(`${role}_member`)}, ${sql(`${role}_bypass`)}`,
  );
  await database.dispose();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const get = async (connectionString: string, path: string, headers: HeadersInit = {}) => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));

  const app = createApp({
    ...testDependencies(),
    services: () => liveServices({ DB: { connectionString } }),
  });

  const response = await app.request(path, { headers }, testEnv());

  return { status: response.status, body: await response.text(), log: lines.join("\n") };
};

describe("readiness", () => {
  it("is ready as the app role", async () => {
    expect((await get(database.app, "/api/health/ready")).status).toBe(200);
  });

  it.each([
    ["the owner", () => database.owner],
    ["a superuser", () => database.superuser],
    ["a role that bypasses row security", () => urlAs(`${role}_bypass`, "test")],
    ["a member of such a role", () => urlAs(`${role}_member`, "test")],
  ])("is not ready as %s", async (_name, url) => {
    const answer = await get(url(), "/api/health/ready");

    expect(answer.status).toBe(503);
    expect(answer.body).toBe('{"status":"not ready"}');
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unsafe-role" });
  });

  it("is not ready when the database does not answer", async () => {
    const answer = await get("postgres://app:hunter2@127.0.0.1:1/none", "/api/health/ready");

    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unreachable" });
  });
});

describe("a database failure", () => {
  it("is a plain 500, and the log has the SQLSTATE but no SQL and no password", async () => {
    const url = urlAs(`${role}_member`, "test");
    const answer = await get(url, "/api/v1/me", { cookie: "__Host-app_session=any" });

    expect(answer.status).toBe(500);
    expect(JSON.parse(answer.log)).toMatchObject({
      error_name: "effect/sql/SqlError",
      error_code: "42501",
    });
    expect(answer.log).not.toMatch(/SELECT|permission denied|test@/u);
    expect(answer.body).not.toMatch(/SELECT|permission|sessions/u);
  });
});
