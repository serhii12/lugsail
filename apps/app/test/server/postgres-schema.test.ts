import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { APP_ROLE, migrate, migrationFiles } from "../../database/postgres/migrations.ts";
import { asSuperuser, createPostgres, tablesWithoutScope } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

it("leaves the app role only the right to read the list of migrations", async () => {
  // A deploy kit gives the app role all four rights on every table each time it runs.
  await asSuperuser(database.superuser, [
    `GRANT SELECT, INSERT, UPDATE, DELETE ON schema_migrations TO ${APP_ROLE}`,
  ]);
  await migrate(database.owner, migrationFiles());

  await expect(
    withConnection(database.app, (sql) => sql`DELETE FROM schema_migrations`),
  ).rejects.toThrow("permission denied");
});

describe("scope columns", () => {
  it("are on every table, or the table says why not", async () => {
    expect(await tablesWithoutScope(database.owner)).toEqual([]);

    await migrate(database.owner, [
      ...migrationFiles(),
      {
        name: "9001_tables.sql",
        sql: `CREATE TABLE one_line (id int PRIMARY KEY, tenant text);
          CREATE TABLE several (
            id int PRIMARY KEY
            -- the tenant_id comes later
          );
          CREATE TABLE scoped (id int PRIMARY KEY, tenant_id uuid NOT NULL);
          CREATE TABLE countries (code text PRIMARY KEY);
          COMMENT ON TABLE countries IS 'No scope: the same for every tenant.';
          CREATE TABLE no_reason (id int PRIMARY KEY);
          COMMENT ON TABLE no_reason IS 'No scope: ';`,
      },
    ]);

    expect(await tablesWithoutScope(database.owner)).toEqual(["no_reason", "one_line", "several"]);
  });
});
