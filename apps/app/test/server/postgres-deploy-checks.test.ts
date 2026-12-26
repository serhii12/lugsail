import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { hyperdriveProblems, roleProblems } from "../../database/postgres/deploy-checks.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/postgres-hyperdrive-api.ts";
import { createPostgres } from "../support/postgres.ts";

const APP_ROLE = "lugsail_app";

let database: Awaited<ReturnType<typeof createPostgres>>;

const prefix = `lugsail_test_${randomUUID().replaceAll("-", "")}`;
const bypass = `${prefix}_bypass`;
const member = `${prefix}_member`;
const owner = `${prefix}_owner`;

const asSuperuser = (statements: ReadonlyArray<string>) =>
  withConnection(database.superuser, (sql) =>
    Effect.forEach(statements, (statement) => sql.unsafe(statement), { discard: true }),
  );

beforeAll(async () => {
  database = await createPostgres();
  await asSuperuser([
    `CREATE ROLE ${bypass} LOGIN BYPASSRLS`,
    `CREATE ROLE ${member} LOGIN`,
    `GRANT ${bypass} TO ${member}`,
    `CREATE ROLE ${owner} LOGIN`,
    `CREATE TABLE owned (user_id text)`,
    `ALTER TABLE owned OWNER TO ${owner}`,
  ]);
});

afterAll(async () => {
  await asSuperuser([`DROP TABLE owned`, `DROP ROLE ${owner}, ${member}, ${bypass}`]);
  await database.dispose();
});

describe("the app role", () => {
  it("passes when it is the role that the migrations expect", async () => {
    expect(await roleProblems(database.owner, APP_ROLE)).toEqual([]);
  });

  it.each([
    ["bypasses row-level security", bypass],
    ["is a member of a role that does", member],
    ["is a superuser", "postgres"],
  ])("fails when it %s", async (_name, role) => {
    expect(await roleProblems(database.owner, role)).toContain(
      `The database role ${role} can skip row-level security, so it could read every tenant. Remove SUPERUSER and BYPASSRLS from it and from the roles it is a member of.`,
    );
  });

  it("fails when it owns a table", async () => {
    expect(await roleProblems(database.owner, owner)).toEqual([
      `The database role ${owner} owns a table, so it could turn row-level security off. Let the owner role own every table.`,
    ]);
  });

  it("fails when it does not exist", async () => {
    expect(await roleProblems(database.owner, `${prefix}_none`)).toEqual([
      `The database has no role ${prefix}_none. Create it before the first migration.`,
    ]);
  });

  it.each([
    ["does not answer", "postgres://app:hunter2@127.0.0.1:1/none"],
    ["has a broken address", "postgres//app:hunter2@db"],
  ])("fails without printing the password when the database %s", async (_name, url) => {
    const problems = await roleProblems(url, APP_ROLE);

    expect(problems).toHaveLength(1);
    expect(problems.join()).toContain("DATABASE_OWNER_URL");
    expect(problems.join()).not.toContain("hunter2");
  });
});

describe("the Hyperdrive config", () => {
  const ID = "7f3a5c1e9b2d4f60817263544a5b6c7d";

  let api: CloudflareApi;

  beforeAll(async () => {
    api = await startCloudflareApi();
  });

  afterAll(() => api.stop());

  const problemsWith = async (user: string, caching: { disabled?: boolean }) => {
    api.answer(`/hyperdrive/configs/${ID}`, { id: ID, name: "db", origin: { user }, caching });

    return hyperdriveProblems(ID, APP_ROLE, api.env);
  };

  it.each([APP_ROLE, `${APP_ROLE}.branch1`])("passes as %s with caching off", async (user) => {
    expect(await problemsWith(user, { disabled: true })).toEqual([]);
  });

  it.each([{ disabled: false }, {}])("fails with caching %j", async (caching) => {
    expect(await problemsWith(APP_ROLE, caching)).toEqual([
      `Query caching is on for Hyperdrive ${ID}, so a read can be a minute old. Run: cf hyperdrive edit ${ID} --caching-disabled`,
    ]);
  });

  it("fails when it connects as another role", async () => {
    expect(await problemsWith("postgres", { disabled: true })).toEqual([
      `Hyperdrive ${ID} connects as postgres. It must connect as ${APP_ROLE}.`,
    ]);
  });

  it("fails when Cloudflare has no such config", async () => {
    expect(await hyperdriveProblems("ffffffffffffffffffffffffffffffff", APP_ROLE, api.env)).toEqual(
      [
        "cf could not read Hyperdrive ffffffffffffffffffffffffffffffff. Check the ID, and give the API token Hyperdrive Read.",
      ],
    );
  });

  it.each(["", "00000000000000000000000000000000"])("fails on the empty ID %j", async (id) => {
    expect(await hyperdriveProblems(id, APP_ROLE, api.env)).toEqual([
      "The production Hyperdrive ID is empty. Create the config, then put its ID in database/postgres/binding.ts.",
    ]);
  });
});
