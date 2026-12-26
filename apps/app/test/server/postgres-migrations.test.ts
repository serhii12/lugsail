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

const FIRST = { name: "0001_a.sql", sql: "CREATE TABLE a (n int);\nINSERT INTO a VALUES (1);" };
const SECOND = { name: "0002_b.sql", sql: "CREATE TABLE b (n int);\nINSERT INTO b VALUES (1);" };

const count = (query: (sql: SqlClient) => Statement<object>) =>
  withConnection(url, (sql) => Effect.map(query(sql), (rows) => rows.length));

beforeAll(async () => {
  await withConnection(ownerUrl("postgres"), (sql) => sql`CREATE DATABASE ${sql(name)}`);
});

afterAll(async () => {
  await dropDatabase(name);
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

  it("keeps nothing of a run that fails halfway", async () => {
    const good = { name: "0004_d.sql", sql: "CREATE TABLE d (n int);" };
    const bad = { name: "0005_e.sql", sql: "CREATE TABLE e (n int);\nSELECT missing FROM e;" };

    await expect(migrate(url, [FIRST, SECOND, good, bad])).rejects.toThrow("missing");
    expect(await migrate(url, [FIRST, SECOND, good])).toEqual(["0004_d.sql"]);
  });
});
