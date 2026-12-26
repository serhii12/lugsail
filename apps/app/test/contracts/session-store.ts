import { Effect, type Layer, Option } from "effect";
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
