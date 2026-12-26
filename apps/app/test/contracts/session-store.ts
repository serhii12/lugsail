import { Effect, Exit, type Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { SessionStore, UserId } from "../../src/server/business/auth/auth.ts";

const attempt = (state: string, expiresAt: number) => ({
  state,
  nonce: `nonce-${state}`,
  codeVerifier: `verifier-${state}`,
  returnTo: "/home",
  expiresAt,
});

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

    it("removes only the session that a new one replaces", async () => {
      const left = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { userId: UserId.make("ana"), createdAt: 1, lastSeenAt: 1 };

          yield* store.insert({ idHash: "old", ...times }, null);
          yield* store.insert({ idHash: "phone", ...times }, null);
          yield* store.insert({ idHash: "new", ...times }, "old");

          return yield* Effect.all(["old", "phone", "new"].map(store.find));
        }),
      );

      expect(left.map(Option.isSome)).toEqual([false, true, true]);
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

    it("keeps the later of two uses, in any order", async () => {
      const seen = await withSessions(
        Effect.gen(function* () {
          const store = yield* SessionStore;
          const times = { userId: UserId.make("ana"), createdAt: 1, lastSeenAt: 1 };

          yield* store.insert({ idHash: "busy", ...times }, null);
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
          const times = { userId: UserId.make("ana"), createdAt: 1, lastSeenAt: 5 };

          yield* store.insert({ idHash: "idle", ...times }, null);
          yield* store.insert({ idHash: "used", ...times }, null);
          yield* store.touch("used", 6);
          yield* store.removeUnused("idle", 5);
          yield* store.removeUnused("used", 5);

          return yield* Effect.all(["idle", "used"].map(store.find));
        }),
      );

      expect(left.map(Option.isSome)).toEqual([false, true]);
    });
  });
