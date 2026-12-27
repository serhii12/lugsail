import { Effect, Exit, type Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import { sha256Hex } from "../../src/server/foundation/crypto.ts";
import { SESSION } from "../support/cookies.ts";
import { userNamed } from "../support/people.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const attempt = (state: string, expiresAt: number) => ({
  state,
  nonce: `nonce-${state}`,
  codeVerifier: `verifier-${state}`,
  returnTo: "/home",
  expiresAt,
});

const NEW_BROWSER = { sessionHash: null, idHashes: [] };

const runWith =
  (services: () => Layer.Layer<SessionStore>) =>
  <A, E>(program: Effect.Effect<A, E, SessionStore>): Promise<A> =>
    Effect.runPromise(Effect.provide(program, services()));

// Every adapter runs these same tests. `services` is read late, because a real database is
// opened in beforeAll.
export const sessionStoreContract = (services: () => Layer.Layer<SessionStore>) =>
  describe("session store", () => {
    const withSessions = runWith(services);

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

    // The times are long past for the real clock, so a store that asks it would remove "valid".
    it("keeps attempts that are valid at the time it is given", async () => {
      const kept = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;

          yield* store.saveAttempt(attempt("valid", 2_000), 0);
          yield* store.saveAttempt(attempt("other", 60_000), 1_000);

          return yield* store.takeAttempt("valid");
        }),
      );

      expect(Option.getOrNull(kept)).toEqual(attempt("valid", 2_000));
    });

    it("fails on a state that is already saved, and keeps the first attempt", async () => {
      const { second, kept } = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;

          yield* store.saveAttempt(attempt("twice", 60_000), 0);

          return {
            second: yield* Effect.exit(
              store.saveAttempt({ ...attempt("twice", 60_000), returnTo: "/other" }, 0),
            ),
            kept: yield* store.takeAttempt("twice"),
          };
        }),
      );

      expect(Exit.isFailure(second)).toBe(true);
      expect(Option.getOrNull(kept)).toEqual(attempt("twice", 60_000));
    });

    it("removes only the other sessions of the browser that signs in or out", async () => {
      const left = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };

          const kept = Effect.map(
            Effect.all(["from-before", "lost", "phone", "new"].map(store.find)),
            (found) => found.map(Option.isSome),
          );

          const laptop = { sessionHash: "from-before", idHashes: ["laptop", "laptop-2"] };

          yield* store.insert({ idHash: "from-before", ...times }, NEW_BROWSER);
          yield* store.insert(
            { idHash: "lost", ...times },
            { sessionHash: null, idHashes: ["laptop-2"] },
          );
          yield* store.insert(
            { idHash: "phone", ...times },
            { sessionHash: null, idHashes: ["phone"] },
          );
          yield* store.insert({ idHash: "new", ...times }, laptop);

          const signedIn = yield* kept;

          yield* store.removeAll({ sessionHash: null, idHashes: ["laptop"] });

          return { signedIn, signedOut: yield* kept };
        }),
      );

      expect(left).toEqual({
        signedIn: [false, false, true, true],
        signedOut: [false, false, true, false],
      });
    });

    it("removes every session of one user, also one with no browser, and of nobody else", async () => {
      const left = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { createdAt: 1, lastSeenAt: 1 };
          const [ana, raj] = [userNamed("ana-everywhere"), userNamed("raj-everywhere")];

          yield* store.insert(
            { idHash: "ana-laptop", userId: ana, ...times },
            { sessionHash: null, idHashes: ["ana-laptop-id"] },
          );
          yield* store.insert({ idHash: "ana-phone", userId: ana, ...times }, NEW_BROWSER);
          yield* store.insert({ idHash: "raj-laptop", userId: raj, ...times }, NEW_BROWSER);
          yield* store.removeAllOf(ana);

          return yield* Effect.all(["ana-laptop", "ana-phone", "raj-laptop"].map(store.find));
        }),
      );

      expect(left.map(Option.isSome)).toEqual([false, false, true]);
    });

    it("stores, touches and removes a session", async () => {
      const states = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;

          const session = {
            idHash: "hash-1",
            userId: userNamed("ana"),
            createdAt: 1,
            lastSeenAt: 1,
          };

          yield* store.insert(session, NEW_BROWSER);
          yield* store.touch("hash-1", 5);

          const touched = yield* store.find("hash-1");

          yield* store.removeAll({ sessionHash: "hash-1", idHashes: [] });

          return { touched, removed: yield* store.find("hash-1") };
        }),
      );

      expect(Option.getOrNull(states.touched)).toEqual({
        idHash: "hash-1",
        userId: userNamed("ana"),
        createdAt: 1,
        lastSeenAt: 5,
      });
      expect(Option.isNone(states.removed)).toBe(true);
    });

    it("purges what ended by itself, and nothing else", async () => {
      const left = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const userId = userNamed("ana");

          yield* store.insert(
            { idHash: "purge-idle", userId, createdAt: 50, lastSeenAt: 100 },
            NEW_BROWSER,
          );
          yield* store.insert(
            { idHash: "purge-old", userId, createdAt: 10, lastSeenAt: 200 },
            NEW_BROWSER,
          );
          yield* store.insert(
            { idHash: "purge-used", userId, createdAt: 11, lastSeenAt: 101 },
            NEW_BROWSER,
          );
          yield* store.saveAttempt(attempt("purge-left", 100), 0);
          yield* store.saveAttempt(attempt("purge-open", 101), 0);

          yield* store.purgeSessions(100, 10);
          yield* store.purgeAttempts(101);

          const sessions = yield* Effect.all(
            ["purge-idle", "purge-old", "purge-used"].map(store.find),
          );

          const attempts = yield* Effect.all(["purge-left", "purge-open"].map(store.takeAttempt));

          return [...sessions.map(Option.isSome), ...attempts.map(Option.isSome)];
        }),
      );

      expect(left).toEqual([false, false, true, false, true]);
    });

    it("removes the sessions of anyone in steps, and every attempt at once", async () => {
      const result = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const names = Array.from({ length: 25 }, (_each, index) => `some-${index}`);

          // What the tests before this one left.
          yield* store.removeSome(1_000);
          yield* store.removeAttempts;

          for (const idHash of names) {
            yield* store.insert(
              { idHash, userId: userNamed(idHash), createdAt: 1, lastSeenAt: 1 },
              NEW_BROWSER,
            );
          }

          yield* store.saveAttempt(attempt("some-open", 60_000), 0);

          const steps = yield* Effect.all([10, 10, 10, 10].map(store.removeSome));

          return {
            steps,
            attempts: [yield* store.removeAttempts, yield* store.removeAttempts],
            open: Option.isSome(yield* store.takeAttempt("some-open")),
            left: (yield* Effect.all(names.map(store.find))).filter(Option.isSome),
          };
        }),
      );

      expect(result).toEqual({ steps: [10, 10, 5, 0], attempts: [1, 0], open: false, left: [] });
    });

    it("keeps the later of two uses, in any order", async () => {
      const seen = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };

          yield* store.insert({ idHash: "busy", ...times }, NEW_BROWSER);
          yield* store.touch("busy", 602_000);
          yield* store.touch("busy", 601_000);

          return yield* store.find("busy");
        }),
      );

      expect(Option.getOrNull(seen)?.lastSeenAt).toBe(602_000);
    });

    it("cleans up a session only when nobody used it since", async () => {
      const left = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { userId: userNamed("ana"), createdAt: 1, lastSeenAt: 5 };

          yield* store.insert({ idHash: "idle", ...times }, NEW_BROWSER);
          yield* store.insert({ idHash: "used", ...times }, NEW_BROWSER);
          yield* store.touch("used", 6);
          yield* store.removeUnused("idle", 5);
          yield* store.removeUnused("used", 5);

          return yield* Effect.all(["idle", "used"].map(store.find));
        }),
      );

      expect(left.map(Option.isSome)).toEqual([false, true]);
    });
  });

export interface SessionDatabase {
  readonly services: ServicesFactory;
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // How this database writes the time of now.
  readonly now: string;
}

// The type of the store cannot hold such a row, but a release before our own user IDs saved them.
export const oldSessionContract = (database: () => SessionDatabase) =>
  it("counts a session with the ID of a provider as none, and removes it", async () => {
    const { services, run, now } = database();
    const token = crypto.randomUUID();
    const idHash = await sha256Hex(token);

    await run(`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
      VALUES ('${idHash}', 'person|ana', ${now}, ${now})`);

    const answer = await createApp({ ...testDependencies(), services }).request(
      "/api/v1/me",
      { headers: { cookie: `${SESSION}=${token}` } },
      testEnv(),
    );

    expect(answer.status).toBe(401);
    expect(await run(`SELECT 1 AS n FROM sessions WHERE id_hash = '${idHash}'`)).toEqual([]);
  });
