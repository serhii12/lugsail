import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { APP_ROLE, migrate, migrationFiles } from "../../database/postgres/migrations.ts";
import {
  asSuperuser,
  createPostgres,
  foreignKeysWithoutIndex,
  tablesWithoutScope,
  uniqueIndexesOpenToNulls,
} from "../support/postgres.ts";

// On indexes that were there before the rule. A new one says it in its own comment.
const MANY_NULLS = {
  "orders_checkout_session_id_key (checkout_session_id)": "Stripe has not made the session yet.",
  "orders_payment_id_key (payment_id)": "Nobody has paid yet.",
  "sessions_browser (browser_hash)": "The session is older than the column.",
  "tenants_personal_of_key (personal_of)": "The workspace is shared.",
};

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

describe("foreign keys", () => {
  it("have an index that finds their rows", async () => {
    expect(await foreignKeysWithoutIndex(database.owner)).toEqual([]);

    await asSuperuser(database.superuser, [
      "CREATE TABLE parents (user_id int, part int, PRIMARY KEY (user_id, part))",
      "CREATE TABLE sizes (user_id int PRIMARY KEY)",
      `CREATE TABLE children (
        user_id int,
        part int,
        first int PRIMARY KEY REFERENCES sizes,
        other int REFERENCES sizes,
        partly int REFERENCES sizes,
        extra int REFERENCES sizes,
        FOREIGN KEY (user_id, part) REFERENCES parents,
        FOREIGN KEY (part, first) REFERENCES parents
      )`,
      "CREATE INDEX ON children (user_id, other, part)",
      "CREATE INDEX ON children (partly) WHERE part > 0",
      "CREATE INDEX ON children (first) INCLUDE (extra)",
    ]);

    expect(await foreignKeysWithoutIndex(database.owner)).toEqual([
      "children (extra)",
      "children (other)",
      "children (partly)",
      "children (user_id, part)",
    ]);

    await asSuperuser(database.superuser, ["CREATE INDEX ON children (part, user_id, extra)"]);

    expect(await foreignKeysWithoutIndex(database.owner)).not.toContain("children (user_id, part)");
  });
});

describe("unique indexes", () => {
  it("say what null means in a column that may be null", async () => {
    const before = Object.keys(MANY_NULLS);

    expect(await uniqueIndexesOpenToNulls(database.owner)).toEqual(before);

    await asSuperuser(database.superuser, [
      `CREATE TABLE uniques (
        user_id int NOT NULL UNIQUE,
        one int UNIQUE NULLS NOT DISTINCT,
        explained int UNIQUE,
        silent int UNIQUE,
        UNIQUE (user_id, one)
      )`,
      "COMMENT ON INDEX uniques_explained_key IS 'Many nulls: not every row has one.'",
      "COMMENT ON INDEX uniques_silent_key IS 'Many nulls: '",
      "CREATE UNIQUE INDEX uniques_set ON uniques (silent) WHERE silent IS NOT NULL",
      "CREATE UNIQUE INDEX uniques_some ON uniques (silent) WHERE silent IS NOT NULL OR user_id > 0",
    ]);

    expect(await uniqueIndexesOpenToNulls(database.owner)).toEqual([
      ...before,
      "uniques_silent_key (silent)",
      "uniques_some (silent)",
      "uniques_user_id_one_key (one)",
    ]);
  });
});
