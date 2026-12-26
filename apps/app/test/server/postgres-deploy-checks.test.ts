import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { roleProblems } from "../../database/postgres/deploy-checks.ts";
import { createPostgres, createUnsafeRoles } from "../support/postgres.ts";

const APP_ROLE = "lugsail_app";
const OWNER_ROLE = "lugsail_owner";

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
    file_reader: "is a member of a pg_ role",
    program_runner: "is a member of a pg_ role",
    data_reader: "is a member of a pg_ role",
    truncate: "has more rights on a table",
    trigger: "has more rights on a table",
    references: "has more rights on a table",
    column_references: "has more rights on a table",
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
    expect((await roleProblems(database.owner, OWNER_ROLE)).join()).toContain("owns");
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
