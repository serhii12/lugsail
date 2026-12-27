import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { roleProblems } from "../../database/postgres/cloudflare/deploy-checks.ts";
import { asSuperuser, createPostgres, createUnsafeRoles } from "../support/postgres.ts";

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
    database: "owns something",
    schema_create: "can create objects",
    file_reader: "is a member of a pg_ role",
    references: "has more rights on a table",
  };

  it.each(Object.entries(REASONS).flatMap(([kind, reason]) => [[`${prefix}_${kind}`, reason]]))(
    "fails as %s, which %s",
    async (role, reason) => {
      const problems = await roleProblems(database.superuser, role);

      expect(problems).toContainEqual(
        expect.stringContaining(`The database role ${role} ${reason}`),
      );
    },
  );

  it("fails as a superuser, and as the role that runs the migrations", async () => {
    expect((await roleProblems(database.owner, "postgres")).join()).toContain("can skip");
    expect((await roleProblems(database.owner, OWNER_ROLE)).join()).toContain("owns");
  });

  // The role `postgres` above also has BYPASSRLS, and a superuser counts as a member of every role.
  it("fails as a member of a superuser that has no BYPASSRLS", async () => {
    const [superuser, member] = [`${prefix}_super`, `${prefix}_super_member`];

    await asSuperuser(database.superuser, [
      `CREATE ROLE ${superuser} SUPERUSER NOBYPASSRLS`,
      `CREATE ROLE ${member}`,
      `GRANT ${superuser} TO ${member}`,
    ]);

    const problems = await roleProblems(database.owner, member);

    await asSuperuser(database.superuser, [`DROP ROLE ${member}, ${superuser}`]);
    expect(problems.join()).toContain("can skip");
  });

  it("fails when it does not exist", async () => {
    expect(await roleProblems(database.owner, `${prefix}_none`)).toEqual([
      `The database has no role ${prefix}_none. Create it before the first migration.`,
    ]);
  });

  it.each([["does not answer", "postgres://app:hunter2@127.0.0.1:1/none"]])(
    "fails without printing the password when the database %s",
    async (_name, url) => {
      const problems = await roleProblems(url, APP_ROLE);

      expect(problems).toHaveLength(1);
      expect(problems.join()).toContain("DATABASE_OWNER_URL");
      expect(problems.join()).not.toContain("hunter2");
    },
  );
});
