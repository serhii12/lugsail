import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { hyperdriveProblems, roleProblems } from "../../database/postgres/deploy-checks.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/postgres-hyperdrive-api.ts";
import { createPostgres, createUnsafeRoles } from "../support/postgres.ts";

const APP_ROLE = "lugsail_app";

let database: Awaited<ReturnType<typeof createPostgres>>;

let roles: Awaited<ReturnType<typeof createUnsafeRoles>>;

const prefix = `test_${randomUUID().slice(0, 8)}`;

beforeAll(async () => {
  database = await createPostgres();
  roles = await createUnsafeRoles(database.superuser, prefix);
});

afterAll(async () => {
  await roles.drop();
  await database.dispose();
});

describe("the app role", () => {
  it("passes when it is the role that the migrations expect", async () => {
    expect(await roleProblems(database.owner, APP_ROLE)).toEqual([]);
  });

  const REASONS = {
    bypass: "can skip row-level security",
    createrole: "can manage roles",
    table: "owns something",
    view: "owns something",
    sequence: "owns something",
    function: "owns something",
    schema: "owns something",
    database: "owns something",
    schema_create: "can create objects",
    database_create: "can create objects",
  };

  it.each(
    Object.entries(REASONS).flatMap(([kind, reason]) => [
      [`${prefix}_${kind}`, reason],
      [`${prefix}_${kind}_member`, reason],
    ]),
  )("fails as %s, which %s", async (role, reason) => {
    const problems = await roleProblems(database.superuser, role);

    expect(problems).toContainEqual(expect.stringContaining(`The database role ${role} ${reason}`));
  });

  it("fails as a superuser, and as the role that runs the migrations", async () => {
    expect((await roleProblems(database.owner, "postgres")).join()).toContain("can skip");
    expect((await roleProblems(database.owner, "lugsail_owner")).join()).toContain("owns");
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
