import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { dropDatabase } from "../../database/postgres/local-databases.ts";
import { ownerUrl } from "../../database/postgres/local.ts";
import { migrate } from "../../database/postgres/migrations.ts";

const name = `lugsail_test_${randomUUID().replaceAll("-", "")}`;
const url = ownerUrl(name);

// For the test that needs a database where no run has made a table yet.
const fresh = `${name}_commit`;

const FIRST = { name: "0001_a.sql", sql: "CREATE TABLE a (n int);\nINSERT INTO a VALUES (1);" };
const SECOND = { name: "0002_b.sql", sql: "CREATE TABLE b (n int);\nINSERT INTO b VALUES (1);" };

const count = (query: (sql: SqlClient) => Statement<object>) =>
  withConnection(url, (sql) => Effect.map(query(sql), (rows) => rows.length));

// A drop waits for a checkpoint of the whole server, which takes seconds while other test files
// write. So no test creates or drops a database inside its own time limit.
beforeAll(async () => {
  await withConnection(ownerUrl("postgres"), (sql) =>
    Effect.forEach([name, fresh], (each) => sql`CREATE DATABASE ${sql(each)}`),
  );
});

// Together, so that the two can wait for the same checkpoint.
afterAll(async () => {
  await Promise.all([dropDatabase(name), dropDatabase(fresh)]);
});

// The tests run in order and share one database, as releases do.
describe("migrate", () => {
  it("applies each file once when two runs start together", async () => {
    const runs = await Promise.all([migrate(url, [FIRST]), migrate(url, [FIRST])]);

    expect(runs.toSorted((a, b) => b.length - a.length)).toEqual([["0001_a.sql"], []]);
    expect(await count((sql) => sql`SELECT n FROM a`)).toBe(1);
  });

  it("applies only the new files of a later release", async () => {
    expect(await migrate(url, [FIRST, SECOND])).toEqual(["0002_b.sql"]);
    expect(await migrate(url, [FIRST, SECOND])).toEqual([]);
  });

  it("refuses to run when an applied file changed, and applies nothing", async () => {
    const changed = { ...FIRST, sql: `${FIRST.sql}\n-- edited` };
    const third = { name: "0003_c.sql", sql: "CREATE TABLE c (n int);" };

    await expect(migrate(url, [changed, SECOND, third])).rejects.toThrow(
      "0001_a.sql changed after it was applied",
    );
    expect(await migrate(url, [FIRST, SECOND])).toEqual([]);
    expect(await count((sql) => sql`SELECT 1 FROM pg_class WHERE relname = 'c'`)).toBe(0);
  });

  it("refuses a file that comes before one that ran already, and applies nothing", async () => {
    const late = { name: "0000_z.sql", sql: "CREATE TABLE z (n int);" };

    await expect(migrate(url, [late, FIRST, SECOND])).rejects.toThrow(
      "0000_z.sql comes before 0002_b.sql",
    );
    expect(await count((sql) => sql`SELECT 1 FROM pg_class WHERE relname = 'z'`)).toBe(0);
  });

  it("refuses a number that is taken, by a file that ran already or by another new one", async () => {
    const again = { name: "0002_z.sql", sql: "CREATE TABLE z (n int);" };
    const twins = ["0003_c.sql", "0003_d.sql"].map((file) => ({ name: file, sql: again.sql }));

    await expect(migrate(url, [FIRST, SECOND, again])).rejects.toThrow(
      "0002_z.sql has the same number as 0002_b.sql",
    );
    await expect(migrate(url, [FIRST, SECOND, ...twins])).rejects.toThrow(
      "0003_d.sql has the same number as 0003_c.sql",
    );
    expect(await count((sql) => sql`SELECT 1 FROM pg_class WHERE relname = 'z'`)).toBe(0);
  });

  it("keeps nothing of a run that fails halfway", async () => {
    const good = { name: "0004_d.sql", sql: "CREATE TABLE d (n int);" };
    const bad = { name: "0005_e.sql", sql: "CREATE TABLE e (n int);\nSELECT missing FROM e;" };

    await expect(migrate(url, [FIRST, SECOND, good, bad])).rejects.toThrow("missing");
    expect(await migrate(url, [FIRST, SECOND, good])).toEqual(["0004_d.sql"]);
  });

  it("refuses a file that ends the transaction, and applies nothing", async () => {
    const before = [FIRST, SECOND, { name: "0004_d.sql", sql: "CREATE TABLE d (n int);" }];
    const one = { name: "0005_one.sql", sql: "BEGIN; CREATE TABLE one (user_id text); COMMIT;" };
    const two = { name: "0006_two.sql", sql: "CREATE TABLE two (n int); SELECT missing FROM two;" };

    await expect(migrate(url, [...before, one, two])).rejects.toThrow("0005_one.sql: BEGIN");
    await expect(
      migrate(url, [...before, { name: "0005_two.sql", sql: "CREATE TABLE two (n int);" }, one]),
    ).rejects.toThrow("0005_one.sql: BEGIN");
    expect(await count((sql) => sql`SELECT 1 FROM pg_class WHERE relname IN ('one', 'two')`)).toBe(
      0,
    );
    expect(await migrate(url, before)).toEqual([]);
  });

  it("lets Postgres split a file, so it runs what no rule of ours can read", async () => {
    const before = [FIRST, SECOND, { name: "0004_d.sql", sql: "CREATE TABLE d (n int);" }];

    const file = {
      name: "0005_functions.sql",
      sql: `CREATE FUNCTION quoted() RETURNS int AS $été$ BEGIN RETURN 1; END $été$ LANGUAGE plpgsql;
        CREATE FUNCTION standard() RETURNS int BEGIN ATOMIC SELECT 1 AS case; SELECT 2; END;
        CREATE FUNCTION cased() RETURNS text AS $a$ SELECT '$A$;'::text; $a$ LANGUAGE sql;
        CREATE TABLE a$b$ (n int); INSERT INTO a$b$ VALUES (standard());`,
    };

    expect(await migrate(url, [...before, file])).toEqual(["0005_functions.sql"]);
    expect(await count((sql) => sql`SELECT quoted(), cased() FROM a$b$ WHERE n = 2`)).toBe(1);
  });

  it("keeps nothing of a file that commits inside a DO block", async () => {
    const file = { name: "0001.sql", sql: "CREATE TABLE g (n int); DO $$ BEGIN COMMIT; END $$;" };

    await expect(migrate(ownerUrl(fresh), [file])).rejects.toThrow(
      "invalid transaction termination",
    );

    const left = await withConnection(
      ownerUrl(fresh),
      (sql) => sql`SELECT 1 FROM pg_class WHERE relname IN ('g', 'schema_migrations')`,
    );

    expect(left).toEqual([]);
  });

  it("refuses to run when an applied file is gone, and applies nothing", async () => {
    const next = { name: "0007_f.sql", sql: "CREATE TABLE f (n int);" };

    await expect(migrate(url, [FIRST, next])).rejects.toThrow(
      "0002_b.sql was applied, but the file is gone",
    );
    expect(await count((sql) => sql`SELECT 1 FROM pg_class WHERE relname = 'f'`)).toBe(0);
  });
});
