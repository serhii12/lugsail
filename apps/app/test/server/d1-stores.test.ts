// The D1 stores against real D1 (workerd SQLite), with every migration applied.
// This covers the SQL itself, such as the one-time login state.
import { Effect, Layer, Option, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { UserId } from "../../src/server/business/auth/principal.ts";
import { SessionStore } from "../../src/server/business/auth/session-store.ts";
import { d1SessionStore } from "../../src/server/business/auth/stores/d1.ts";
import { applyMigrations } from "../../src/server/foundation/migrations.ts";
import { createD1, tablesWithoutScope } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

const withSessions = <A, E>(program: Effect.Effect<A, E, SessionStore>) =>
  Effect.runPromise(Effect.provide(program, Layer.fresh(d1SessionStore(database.db))));

const attempt = (state: string, expiresAt: number) => ({
  state,
  nonce: `nonce-${state}`,
  codeVerifier: `verifier-${state}`,
  returnTo: "/home",
  expiresAt,
});

describe("d1SessionStore", () => {
  it("hands out a login attempt once", async () => {
    const taken = await withSessions(
      Effect.gen(function* () {
        const store = yield* SessionStore;

        yield* store.saveAttempt(attempt("once", 60_000), 0);

        return [yield* store.takeAttempt("once"), yield* store.takeAttempt("once")];
      }),
    );

    expect(taken.map(Option.isSome)).toEqual([true, false]);
  });

  it("removes expired attempts when it saves a new one", async () => {
    const left = await withSessions(
      Effect.gen(function* () {
        const store = yield* SessionStore;

        yield* store.saveAttempt(attempt("old", 999), 0);
        yield* store.saveAttempt(attempt("new", 60_000), 1_000);

        return yield* store.takeAttempt("old");
      }),
    );

    expect(Option.isNone(left)).toBe(true);
  });

  it("stores, touches and removes a session", async () => {
    const states = await withSessions(
      Effect.gen(function* () {
        const store = yield* SessionStore;

        const session = {
          idHash: "hash-1",
          userId: UserId.make("ana"),
          createdAt: 1,
          lastSeenAt: 1,
        };

        yield* store.insert(session, null);
        yield* store.touch("hash-1", 5);

        const touched = yield* store.find("hash-1");

        yield* store.remove("hash-1");

        return { touched, removed: yield* store.find("hash-1") };
      }),
    );

    expect(Option.getOrNull(states.touched)).toEqual({
      idHash: "hash-1",
      userId: "ana",
      createdAt: 1,
      lastSeenAt: 5,
    });
    expect(Option.isNone(states.removed)).toBe(true);
  });
});

describe("migrations", () => {
  it("records each file and applies only files it has not seen", async () => {
    // createD1 applied every file. A second pass finds nothing new.
    expect(await applyMigrations(database.db, {})).toEqual([]);

    const added = await applyMigrations(database.db, {
      "migrations/9999_probe.sql": "-- probe\nCREATE TABLE probe (id INTEGER PRIMARY KEY);\n",
    });

    expect(added).toEqual(["9999_probe.sql"]);
    expect(
      await applyMigrations(database.db, { "migrations/9999_probe.sql": "SELECT 1;" }),
    ).toEqual([]);

    const names = await database.db.prepare("SELECT name FROM d1_migrations ORDER BY id").all();

    const rows = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(
      names.results,
    );

    expect(rows.map((row) => row.name)).toEqual(["0001_init.sql", "9999_probe.sql"]);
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
        CREATE TABLE countries (code TEXT PRIMARY KEY -- allow: the same for every tenant
        );`,
    });

    const found = await tablesWithoutScope(scratch.db);

    await scratch.dispose();
    expect(migrated).toEqual([]);
    expect(found).toEqual(["excused", "one_line", "several"]);
  });
});
