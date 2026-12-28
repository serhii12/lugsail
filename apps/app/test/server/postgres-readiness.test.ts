import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { servicesOn } from "../../database/postgres/composition.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import { dropDatabase } from "../../database/postgres/local-databases.ts";
import { appUrl, ownerUrl } from "../../database/postgres/local.ts";
import { newestMigration } from "../../database/postgres/migrations.ts";
import type { HostEnv } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { SESSION } from "../support/cookies.ts";
import { startFrozenPostgres } from "../support/postgres-frozen.ts";
import { asSuperuser, createPostgres, createUnsafeRoles } from "../support/postgres.ts";
import { testDependencies, testEnv } from "../support/server.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

const APP_ROLE = "lugsail_app";

const role = `test_${randomUUID().slice(0, 8)}`;

const urlAs = (user: string, password: string): string => {
  const url = new URL(database.superuser);

  [url.username, url.password] = [user, password];

  return url.href;
};

const databaseName = (): string => new URL(database.superuser).pathname.slice(1);

let roles: Awaited<ReturnType<typeof createUnsafeRoles>>;

// Has no right of its own, and owns nothing.
const plain = `${role}_plain`;

// Signs in as a member of the owner, then acts as the app role until RESET ROLE.
const disguised = `${role}_disguised`;

const READY = "/api/health/ready";

beforeAll(async () => {
  database = await createPostgres();
  roles = await createUnsafeRoles(database.superuser, role);
  await asSuperuser(database.superuser, [
    `CREATE ROLE ${plain} LOGIN PASSWORD 'test'`,
    `CREATE ROLE ${disguised} LOGIN PASSWORD 'test'`,
    `GRANT lugsail_owner, ${APP_ROLE} TO ${disguised}`,
    `ALTER ROLE ${disguised} SET role = ${APP_ROLE}`,
  ]);
});

afterAll(async () => {
  await roles.drop();
  await asSuperuser(database.superuser, [`DROP ROLE ${plain}, ${disguised}`]);
  await database.dispose();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const get = async (
  connectionString: string,
  path: string,
  headers: HeadersInit = {},
  env: Partial<HostEnv> = {},
) => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));

  const app = createApp({
    ...testDependencies(),
    services: () => servicesOn(postgresClient(connectionString)),
  });

  const response = await app.request(path, { headers }, { ...testEnv(), ...env });

  return { status: response.status, body: await response.text(), log: lines.join("\n") };
};

const UNSAFE: ReadonlyArray<readonly [string, () => string]> = [
  ["the owner", () => database.owner],
  ["a superuser", () => database.superuser],
  ...[
    "bypass",
    "createrole",
    "table",
    "schema_create",
    "database_create",
    "file_reader",
    "references",
    "column_references",
  ].map((kind) => [kind, () => urlAs(`${role}_${kind}`, "test")] as const),
  ["a member of bypass", () => urlAs(`${role}_bypass_member`, "test")],
];

describe("readiness", () => {
  it("is ready as the app role", async () => {
    expect((await get(database.app, "/api/health/ready")).status).toBe(200);
  });

  it("is ready as another role that has no such right, once it may read the migrations", async () => {
    const before = await get(urlAs(plain, "test"), READY);

    await asSuperuser(database.superuser, [`GRANT SELECT ON schema_migrations TO ${plain}`]);

    const after = await get(urlAs(plain, "test"), READY);

    await asSuperuser(database.superuser, [`REVOKE SELECT ON schema_migrations FROM ${plain}`]);
    expect(JSON.parse(before.log)).toMatchObject({ database: "schema-behind", status: 503 });
    expect(after.status).toBe(200);
  });

  it("is ready when the database is ahead, so that an older release can come back", async () => {
    await asSuperuser(database.superuser, [
      "INSERT INTO schema_migrations (name, checksum) VALUES ('9999_next.sql', '')",
    ]);

    expect((await get(database.app, READY)).status).toBe(200);
  });

  it("is not ready on a database that is behind", async () => {
    const rename = (from: string, to: string) =>
      asSuperuser(database.superuser, [
        `UPDATE schema_migrations SET name = '${to}' WHERE name = '${from}'`,
      ]);

    await rename(newestMigration(), "0000_other.sql");

    const answer = await get(database.app, READY);

    await rename("0000_other.sql", newestMigration());

    expect(answer).toMatchObject({ status: 503, body: '{"status":"not ready"}' });
    expect(JSON.parse(answer.log)).toMatchObject({ database: "schema-behind" });
  });

  it("is not ready on an empty database", async () => {
    const name = `lugsail_test_${randomUUID().replaceAll("-", "")}`;

    await withConnection(ownerUrl("postgres"), (sql) => sql`CREATE DATABASE ${sql(name)}`);

    const answer = await get(appUrl(name), READY);

    await dropDatabase(name);
    expect(JSON.parse(answer.log)).toMatchObject({ database: "schema-behind", status: 503 });
    // Making a database copies a template, which takes seconds on a busy machine.
  }, 30_000);

  it.each(UNSAFE)("is not ready as %s", async (_name, url) => {
    const answer = await get(url(), "/api/health/ready");

    expect(answer.status).toBe(503);
    expect(answer.body).toBe('{"status":"not ready"}');
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unsafe-role" });
  });

  it("is not ready when the login role only acts as the app role", async () => {
    const answer = await get(urlAs(disguised, "test"), READY);

    expect(JSON.parse(answer.log)).toMatchObject({ database: "unsafe-role", status: 503 });
  });

  it("is not ready when the login role acts as another role that is harmless", async () => {
    await asSuperuser(database.superuser, [
      `GRANT ${plain} TO ${APP_ROLE}`,
      `ALTER ROLE ${APP_ROLE} IN DATABASE ${databaseName()} SET role = ${plain}`,
    ]);

    // A direct connection, because the pooler keeps connections from before the change.
    const answer = await get(urlAs(APP_ROLE, "dev-only-app"), READY);

    await asSuperuser(database.superuser, [
      `ALTER ROLE ${APP_ROLE} IN DATABASE ${databaseName()} RESET role`,
      `REVOKE ${plain} FROM ${APP_ROLE}`,
    ]);

    expect(answer.status).toBe(503);
  });

  // Neither role is unsafe, and no setting of a role shows it.
  it("is not ready when the connection itself asks to act as another role", async () => {
    await asSuperuser(database.superuser, [`GRANT ${APP_ROLE} TO ${plain}`]);

    const url = new URL(urlAs(plain, "test"));

    url.searchParams.set("options", `-c role=${APP_ROLE}`);

    const answer = await get(url.href, READY);

    await asSuperuser(database.superuser, [`REVOKE ${APP_ROLE} FROM ${plain}`]);
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unsafe-role", status: 503 });
  });

  it("is not ready when everyone has a right on a table that the app does not need", async () => {
    await asSuperuser(database.superuser, ["GRANT TRIGGER ON sessions TO PUBLIC"]);

    const answer = await get(database.app, READY);

    await asSuperuser(database.superuser, ["REVOKE TRIGGER ON sessions FROM PUBLIC"]);
    expect(answer.status).toBe(503);
  });

  it("is not ready with the MAINTAIN right, on a Postgres that has it", async () => {
    const hasRight = await asSuperuser(database.superuser, [
      `GRANT MAINTAIN ON sessions TO ${APP_ROLE}`,
    ]).then(
      () => true,
      () => false,
    );

    const answer = await get(database.app, READY);

    if (hasRight) {
      await asSuperuser(database.superuser, [`REVOKE MAINTAIN ON sessions FROM ${APP_ROLE}`]);
    }

    expect(answer.status).toBe(hasRight ? 503 : 200);
  });

  // pg_net on Supabase does this, and its grants cannot be revoked there.
  it("is ready when an extension gives everyone all rights on its own table", async () => {
    await asSuperuser(database.superuser, [
      "CREATE TABLE extension_queue (n int)",
      "GRANT ALL ON extension_queue TO PUBLIC",
      "ALTER EXTENSION plpgsql ADD TABLE extension_queue",
    ]);

    const answer = await get(database.app, READY);

    await asSuperuser(database.superuser, [
      "ALTER EXTENSION plpgsql DROP TABLE extension_queue",
      "DROP TABLE extension_queue",
    ]);
    expect(answer.status).toBe(200);
  });

  it("is not ready when the database does not answer", async () => {
    const answer = await get("postgres://app:hunter2@127.0.0.1:1/none", "/api/health/ready");

    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unreachable" });
  });
});

const stateAt = async (url: string, path: string) => {
  const { status, log } = await get(url, path, {}, { AUTH_CLIENT_SECRET: "" });

  return [status, JSON.parse(log).database, JSON.parse(log).settings];
};

it("/up answers for the database only, because a deploy kit sets nothing else", async () => {
  const settings = "AUTH_CLIENT_SECRET is empty";

  expect(await stateAt(database.app, "/up")).toEqual([200, "ready", settings]);
  expect(await stateAt(database.app, READY)).toEqual([503, "ready", settings]);
  expect(await stateAt(urlAs(`${role}_bypass`, "test"), "/up")).toEqual([
    503,
    "unsafe-role",
    settings,
  ]);
  expect(await stateAt(urlAs(plain, "test"), "/up")).toEqual([503, "schema-behind", settings]);
});

// The start message of a connection names its user, and the first query of the check reads pg_roles.
it.each([
  ["to a new connection", APP_ROLE],
  ["to a query", "pg_roles"],
])(
  "is not ready, and says so in time, when the database does not answer %s",
  async (_name, at) => {
    const frozen = await startFrozenPostgres(database.app, at);
    const started = Date.now();
    const answer = await get(frozen.url, READY);
    const took = Date.now() - started;

    frozen.stop();
    expect(frozen.froze()).toBe(true);
    // The connection, and after a query also the one that asks to cancel it. Never a chain of them.
    expect(frozen.connections()).toBeLessThanOrEqual(2);
    expect(answer).toMatchObject({ status: 503, body: '{"status":"not ready"}' });
    expect(JSON.parse(answer.log)).toMatchObject({ database: "unreachable" });
    expect(took).toBeLessThan(4_500);
  },
  20_000,
);

describe("a database failure", () => {
  it("is a plain 500, and the log has the SQLSTATE but no SQL and no password", async () => {
    const url = urlAs(plain, "test");
    const answer = await get(url, "/api/v1/me", { cookie: `${SESSION}=any` });

    expect(answer.status).toBe(500);
    expect(JSON.parse(answer.log)).toMatchObject({
      error_name: "effect/sql/SqlError",
      error_code: "42501",
    });
    expect(answer.log).not.toMatch(/SELECT|permission denied|test@/u);
    expect(answer.body).not.toMatch(/SELECT|permission|sessions/u);
  });
});
