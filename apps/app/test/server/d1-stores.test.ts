// The D1 stores against real D1 (workerd SQLite), with every migration applied.
// This covers the SQL itself, such as the one-time login state.
import { Effect, Layer, Option, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { UserId } from "../../src/server/business/auth/principal.ts";
import { SessionStore } from "../../src/server/business/auth/session-store.ts";
import { d1SessionStore } from "../../src/server/business/auth/stores/d1.ts";
import {
  IDEMPOTENCY_TTL_MS,
  IdempotencyStore,
} from "../../src/server/business/idempotency/store.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/stores/d1.ts";
import { applyMigrations } from "../../src/server/foundation/migrations.ts";
import { createD1 } from "../support/d1.ts";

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

        yield* store.saveAttempt(attempt("once", Date.now() + 60_000));

        return [yield* store.takeAttempt("once"), yield* store.takeAttempt("once")];
      }),
    );

    expect(taken.map(Option.isSome)).toEqual([true, false]);
  });

  it("removes expired attempts when it saves a new one", async () => {
    const left = await withSessions(
      Effect.gen(function* () {
        const store = yield* SessionStore;

        yield* store.saveAttempt(attempt("old", Date.now() - 1));
        yield* store.saveAttempt(attempt("new", Date.now() + 60_000));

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

        yield* store.insert(session);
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

const withKeys = <A>(program: Effect.Effect<A, never, IdempotencyStore>) =>
  Effect.runPromise(Effect.provide(program, d1IdempotencyStore(database.db)));

describe("d1IdempotencyStore", () => {
  const ana = UserId.make("idem-ana");

  it("lets one request claim a key, then replays its saved response", async () => {
    const claims = await withKeys(
      Effect.gen(function* () {
        const store = yield* IdempotencyStore;
        const first = yield* store.claim(ana, "key-00001", "fp-1", 1_000);
        const during = yield* store.claim(ana, "key-00001", "fp-1", 1_001);

        yield* store.complete(ana, "key-00001", 200, '{"ok":true}');

        const after = yield* store.claim(ana, "key-00001", "fp-1", 1_002);
        const other = yield* store.claim(ana, "key-00001", "fp-2", 1_003);

        return [first, during, after, other];
      }),
    );

    expect(claims).toEqual([
      { state: "claimed" },
      { state: "in-progress" },
      { state: "replay", status: 200, body: '{"ok":true}' },
      { state: "mismatch" },
    ]);
  });

  it("keeps keys apart per user", async () => {
    const bea = UserId.make("idem-bea");

    const claim = await withKeys(
      IdempotencyStore.use((store) => store.claim(bea, "key-00001", "fp-9", 1_000)),
    );

    expect(claim).toEqual({ state: "claimed" });
  });

  it("frees a released key and drops keys older than the TTL", async () => {
    const claims = await withKeys(
      Effect.gen(function* () {
        const store = yield* IdempotencyStore;

        yield* store.claim(ana, "key-00002", "fp-1", 5_000);
        yield* store.release(ana, "key-00002");

        const released = yield* store.claim(ana, "key-00002", "fp-2", 5_001);

        yield* store.complete(ana, "key-00002", 200, "{}");

        const expired = yield* store.claim(ana, "key-00002", "fp-3", 5_002 + IDEMPOTENCY_TTL_MS);

        return [released, expired];
      }),
    );

    expect(claims).toEqual([{ state: "claimed" }, { state: "claimed" }]);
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
