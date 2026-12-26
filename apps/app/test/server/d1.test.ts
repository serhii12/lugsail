import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { openLocalD1 } from "../../database/d1/local.ts";
import { applyMigrations } from "../../database/d1/migrations.ts";
import { d1SessionStore } from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/internal/stores/d1.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";
import { createD1, tablesWithoutScope } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

sessionStoreContract(() => d1SessionStore(database.db));

idempotencyStoreContract(() => d1IdempotencyStore(database.db));

describe("migrations", () => {
  it("records each file and applies only files it has not seen", async () => {
    // createD1 applied every file. A second pass finds nothing new.
    expect(await applyMigrations(database.db, {})).toEqual([]);

    const added = await applyMigrations(database.db, {
      "9999_probe.sql": "-- probe\nCREATE TABLE probe (id INTEGER PRIMARY KEY);\n",
    });

    expect(added).toEqual(["9999_probe.sql"]);
    expect(await applyMigrations(database.db, { "9999_probe.sql": "SELECT 1;" })).toEqual([]);

    const names = await database.db.prepare("SELECT name FROM d1_migrations ORDER BY id").all();

    const rows = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(
      names.results,
    );

    expect(rows.map((row) => row.name)).toEqual([
      "0001_init.sql",
      "0002_idempotency_answer.sql",
      "0003_tenants.sql",
      "9999_probe.sql",
    ]);
  });
});

describe("the order of migrations", () => {
  it("is by number, then by code point, as cf has it", async () => {
    const scratch = await openLocalD1("order");

    const applied = await applyMigrations(scratch.db, {
      "0010_a.sql": "SELECT 1;",
      "9_b.sql": "SELECT 1;",
      "0010_B.sql": "SELECT 1;",
    });

    await scratch.dispose();
    expect(applied).toEqual(["9_b.sql", "0010_B.sql", "0010_a.sql"]);
  });

  it("refuses a file that comes before one that ran already, and applies nothing", async () => {
    const scratch = await createD1();
    const late = { "0001_late.sql": "CREATE TABLE late (user_id TEXT);" };

    await expect(applyMigrations(scratch.db, late)).rejects.toThrow("0001_late.sql comes before");

    const found = await scratch.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'late'")
      .first();

    await scratch.dispose();
    expect(found).toBeNull();
  });
});

describe("scope columns", () => {
  it("are on every table, or the table says why not", async () => {
    const scratch = await createD1();
    const migrated = await tablesWithoutScope(scratch.db);

    await applyMigrations(scratch.db, {
      "9001_tables.sql": `CREATE TABLE one_line (id INTEGER PRIMARY KEY, tenant TEXT);
        CREATE TABLE several (
          id INTEGER PRIMARY KEY
          -- the tenant_id comes later
        ) STRICT;
        CREATE TABLE scoped (id INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL);
        CREATE TABLE excused (id INTEGER PRIMARY KEY); -- allow: outside the statement
        CREATE TABLE no_reason (id INTEGER PRIMARY KEY -- allow:
        );
        CREATE TABLE countries (code TEXT PRIMARY KEY -- allow: the same for every tenant
        );`,
    });

    const found = await tablesWithoutScope(scratch.db);

    await scratch.dispose();
    expect(migrated).toEqual([]);
    expect(found).toEqual(["excused", "no_reason", "one_line", "several"]);
  });
});
