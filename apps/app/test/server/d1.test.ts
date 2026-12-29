import { readdirSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { openLocalD1 } from "../../database/d1/local.ts";
import {
  applyMigrations,
  MIGRATIONS_DIR,
  migrationFiles,
  newestMigration,
} from "../../database/d1/migrations.ts";
import {
  d1IdentityStore,
  d1SessionStore,
} from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/internal/stores/d1.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { identityDatabaseContract } from "../contracts/identity-database.ts";
import { identityStoreContract } from "../contracts/identity-store.ts";
import { providerSwitchContract } from "../contracts/provider-switch.ts";
import { oldSessionContract, sessionStoreContract } from "../contracts/session-store.ts";
import { signInRaceContract } from "../contracts/sign-in-races.ts";
import { signOutEveryoneContract } from "../contracts/sign-out-everyone.ts";
import { userIdConversionContract } from "../contracts/user-id-conversion.ts";
import { createD1, tablesWithoutScope } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

sessionStoreContract(() => d1SessionStore(database.db));

identityStoreContract(() => d1IdentityStore(database.db));

const run = async (statement: string) => (await database.db.prepare(statement).all()).results;

const services = () => liveServices({ DB: database.db });

oldSessionContract(() => ({ services, run, now: "unixepoch() * 1000" }));

providerSwitchContract(() => ({ services, runAsOwner: run }));

identityDatabaseContract(() => ({
  run,
  keepsLinksFromApp: false,
}));

signInRaceContract(() => ({
  services,
  authStores: Layer.merge(d1IdentityStore(database.db), d1SessionStore(database.db)),
}));

signOutEveryoneContract(() => ({
  services,
  run,
  now: "unixepoch() * 1000",
  onDatabase: {
    ok: true,
    run: (program) =>
      Effect.runPromise(
        Effect.provide(program, [
          d1SessionStore(database.db),
          d1JobStore(database.db),
          d1OrderStore(database.db),
        ]),
      ),
  },
}));

idempotencyStoreContract(() => d1IdempotencyStore(database.db));

describe("a project from before our own user IDs", () => {
  let old: Awaited<ReturnType<typeof createD1>>;

  beforeAll(async () => {
    old = await createD1();
  }, 30_000);

  afterAll(async () => {
    await old.dispose();
  });

  userIdConversionContract(() => ({
    services: () => liveServices({ DB: old.db }),
    run: async (statement) => (await old.db.prepare(statement).all()).results,
    runAsOwner: async (statement) => (await old.db.prepare(statement).all()).results,
    now: "unixepoch() * 1000",
    later: "(unixepoch() + 86400) * 1000",
    part: "d1",
    convert: (sql) =>
      applyMigrations(old.db, [...migrationFiles(), { name: "9000_user_ids.sql", sql }]),
    addTenants: async (own, shared) => {
      await old.db.batch(
        [
          `INSERT INTO tenants (id, personal_of) VALUES ('${own}', 'old|ana')`,
          `INSERT INTO tenants (id, name) VALUES ('${shared}', 'Shared')`,
          `INSERT INTO members VALUES ('${own}', 'old|ana', 'owner'),
             ('${shared}', 'old|ana', 'owner'), ('${shared}', 'old|bob', 'member')`,
          `INSERT INTO audit_events (tenant_id, user_id, name, details)
           VALUES ('${own}', 'old|ana', 'tenant.created', '{}')`,
        ].map((statement) => old.db.prepare(statement)),
      );
    },
  }));

  it("has the guard on its members back", async () => {
    await expect(old.db.prepare("UPDATE members SET role = 'member'").run()).rejects.toThrow(
      "never changes",
    );
  });
});

describe("migrations", () => {
  it("records each file and applies only files it has not seen", async () => {
    const files = [
      ...migrationFiles(),
      {
        name: "9999_probe.sql",
        sql: "-- probe\nCREATE TABLE probe (id INTEGER PRIMARY KEY);\n",
      },
    ];

    expect(await applyMigrations(database.db, files)).toEqual(["9999_probe.sql"]);
    expect(await applyMigrations(database.db, files)).toEqual([]);

    const names = await database.db.prepare("SELECT name FROM d1_migrations ORDER BY id").all();

    const rows = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(
      names.results,
    );

    expect(rows.map((row) => row.name)).toEqual([
      "0001_init.sql",
      "0002_idempotency_answer.sql",
      "0003_tenants.sql",
      "0004_browser_sessions.sql",
      "0005_orders.sql",
      "0006_jobs.sql",
      "0007_paid_jobs.sql",
      "0008_identities.sql",
      "0009_failed_jobs_hold.sql",
      "0010_jobs_run_again.sql",
      "0011_audit_agent_client.sql",
      "9999_probe.sql",
    ]);
  });
});

const filesNamed = (names: ReadonlyArray<string>) =>
  names.map((name) => ({ name: `${name}.sql`, sql: `CREATE TABLE ${name.slice(5)} (n INTEGER);` }));

describe("the order of migrations", () => {
  it("names the newest file of the folder", () => {
    expect(newestMigration()).toBe(readdirSync(MIGRATIONS_DIR).toSorted().at(-1));
  });

  it("is by number", async () => {
    const scratch = await openLocalD1("order");
    const files = ["0010_a.sql", "9_b.sql"].map((name) => ({ name, sql: "SELECT 1;" }));
    const applied = await applyMigrations(scratch.db, files);

    await scratch.dispose();
    expect(applied).toEqual(["9_b.sql", "0010_a.sql"]);
  });

  it.each([
    ["a late file", ["0001_a", "0002_late", "0003_b"], "0002_late.sql comes before 0003_b.sql"],
    ["a number that ran", ["0001_a", "0003_b", "0003_z"], "0003_z.sql has the same number"],
    ["two new with one number", ["0001_a", "0003_b", "0004_c", "0004_d"], "0004_d.sql has the"],
    ["a file that is gone", ["0001_a"], "0003_b.sql was applied, but the file is gone"],
    ["a file with a new name", ["0001_a", "0003_z"], "0003_b.sql was applied, but the file is"],
  ])("refuses %s, and applies nothing", async (_name, names, problem) => {
    const scratch = await openLocalD1("refused");

    await applyMigrations(scratch.db, filesNamed(["0001_a", "0003_b"]));
    await expect(applyMigrations(scratch.db, filesNamed(names))).rejects.toThrow(problem);

    const ran = await scratch.db.prepare("SELECT name FROM d1_migrations").all();

    await scratch.dispose();
    expect(ran.results).toEqual([{ name: "0001_a.sql" }, { name: "0003_b.sql" }]);
  });
});

describe("scope columns", () => {
  it("are on every table, or the table says why not", async () => {
    const scratch = await createD1();
    const migrated = await tablesWithoutScope(scratch.db);

    await applyMigrations(scratch.db, [
      ...migrationFiles(),
      {
        name: "9001_tables.sql",
        sql: `CREATE TABLE one_line (id INTEGER PRIMARY KEY, tenant TEXT);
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
      },
    ]);

    const found = await tablesWithoutScope(scratch.db);

    await scratch.dispose();
    expect(migrated).toEqual([]);
    expect(found).toEqual(["excused", "no_reason", "one_line", "several"]);
  });
});
