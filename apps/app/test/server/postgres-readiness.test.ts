import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { dropDatabase } from "../../database/postgres/local-databases.ts";
import { ownerUrl } from "../../database/postgres/local.ts";
import { createApp } from "../../src/server/app/app.ts";
import {
  asSuperuser,
  createPostgres,
  createUnsafeRoles,
  UNSAFE_KINDS,
} from "../support/postgres.ts";
import { testDependencies, testEnv } from "../support/server.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

const role = `test_${randomUUID().slice(0, 8)}`;

const urlAs = (user: string, password: string): string => {
  const url = new URL(database.superuser);

  [url.username, url.password] = [user, password];

  return url.href;
};

let roles: Awaited<ReturnType<typeof createUnsafeRoles>>;

// Has no right of its own, and owns nothing.
const plain = `${role}_plain`;

const empty = `${role}_empty`;

beforeAll(async () => {
  database = await createPostgres();
  roles = await createUnsafeRoles(database.superuser, role);
  await asSuperuser(database.superuser, [
    `CREATE ROLE ${plain} LOGIN PASSWORD 'test'`,
    `CREATE DATABASE ${empty} OWNER lugsail_owner`,
  ]);
});

afterAll(async () => {
  await roles.drop();
  await asSuperuser(database.superuser, [`DROP ROLE ${plain}`]);
  await dropDatabase(empty);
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

const UNSAFE: ReadonlyArray<readonly [string, () => string]> = [
  ["the owner", () => database.owner],
  ["the owner of an empty database", () => ownerUrl(empty)],
  ["a superuser", () => database.superuser],
  ...UNSAFE_KINDS.flatMap((kind) => [
    [kind, () => urlAs(`${role}_${kind}`, "test")] as const,
    [`a member of ${kind}`, () => urlAs(`${role}_${kind}_member`, "test")] as const,
  ]),
];

describe("readiness", () => {
  it("is ready as the app role", async () => {
    expect((await get(database.app, "/api/health/ready")).status).toBe(200);
  });

  it("is ready as another role that has no such right", async () => {
    expect((await get(urlAs(plain, "test"), "/api/health/ready")).status).toBe(200);
  });

  it.each(UNSAFE)("is not ready as %s", async (_name, url) => {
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
    const url = urlAs(plain, "test");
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
