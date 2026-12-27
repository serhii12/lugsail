// Session timeouts on a test clock. No waiting, no Date mocks.
import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";

import {
  Auth,
  LoginExpired,
  type Principal,
  SESSION_POLICY,
  SessionStore,
} from "../../src/server/business/auth/auth.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import {
  memoryIdentityStore,
  memorySessionStore,
} from "../../src/server/business/auth/internal/stores/memory.ts";
import { sha256Hex } from "../../src/server/foundation/crypto.ts";
import { userNamed } from "../support/people.ts";

const ana: Principal = { userId: userNamed("ana") };
const laptop = { sessionToken: undefined, ids: ["laptop"] };

const run = <A, E>(program: Effect.Effect<A, E, Auth>) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Layer.merge(
          authLayer.pipe(Layer.provide([memoryIdentityStore(), memorySessionStore()])),
          TestClock.layer(),
        ),
      ),
    ),
  );

const isActive = (token: string) =>
  Auth.use((auth) => auth.resolveSession(token)).pipe(Effect.map(Option.isSome));

describe("session timeouts", () => {
  it("ends a session after the idle timeout", async () => {
    const active = await run(
      Effect.gen(function* () {
        const token = yield* Auth.use((auth) => auth.startSession(ana, laptop));

        yield* TestClock.adjust(SESSION_POLICY.idleTimeout);

        return yield* isActive(token);
      }),
    );

    expect(active).toBe(false);
  });

  it("removes an expired session when someone still uses it", async () => {
    const left = await Effect.runPromise(
      Effect.gen(function* () {
        const token = yield* Auth.use((auth) => auth.startSession(ana, laptop));

        yield* TestClock.adjust(SESSION_POLICY.idleTimeout);
        yield* isActive(token);

        const idHash = yield* Effect.promise(() => sha256Hex(token));

        return yield* SessionStore.use((store) => store.find(idHash));
      }).pipe(
        Effect.provide(
          Layer.merge(
            authLayer.pipe(
              Layer.provideMerge(memorySessionStore()),
              Layer.provide(memoryIdentityStore()),
            ),
            TestClock.layer(),
          ),
        ),
      ),
    );

    expect(Option.isNone(left)).toBe(true);
  });

  it("keeps an active session alive past one idle window", async () => {
    const active = await run(
      Effect.gen(function* () {
        const token = yield* Auth.use((auth) => auth.startSession(ana, laptop));

        yield* TestClock.adjust(SESSION_POLICY.idleTimeout - SESSION_POLICY.touchInterval);
        yield* isActive(token);
        yield* TestClock.adjust(SESSION_POLICY.idleTimeout - SESSION_POLICY.touchInterval);

        return yield* isActive(token);
      }),
    );

    expect(active).toBe(true);
  });

  it("ends even an active session at the absolute timeout", async () => {
    const active = await run(
      Effect.gen(function* () {
        const token = yield* Auth.use((auth) => auth.startSession(ana, laptop));
        const step = SESSION_POLICY.idleTimeout / 2;

        for (let elapsed = 0; elapsed < SESSION_POLICY.absoluteTimeout; elapsed += step) {
          yield* TestClock.adjust(step);
          yield* isActive(token);
        }

        return yield* isActive(token);
      }),
    );

    expect(active).toBe(false);
  });
});

describe("two requests at once", () => {
  it("keep a session that one of them used while the other found it expired", async () => {
    const stored = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* SessionStore;

        // The other request lands between the read and the clean-up.
        const overtaken = {
          ...store,
          find: (idHash: string) =>
            Effect.tap(store.find(idHash), () => store.touch(idHash, SESSION_POLICY.idleTimeout)),
        };

        const auth = authLayer.pipe(
          Layer.provide([memoryIdentityStore(), Layer.succeed(SessionStore)(overtaken)]),
        );

        return yield* Effect.gen(function* () {
          const token = yield* Auth.use((service) => service.startSession(ana, laptop));

          yield* TestClock.adjust(SESSION_POLICY.idleTimeout);
          yield* isActive(token);

          return yield* isActive(token);
        }).pipe(Effect.provide(auth));
      }).pipe(Effect.provide(Layer.merge(memorySessionStore(), TestClock.layer()))),
    );

    expect(stored).toBe(true);
  });
});

describe("login attempts", () => {
  it("can be completed once", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const attempt = yield* Auth.use((auth) => auth.beginLogin("/"));

        yield* Auth.use((auth) => auth.completeLogin(attempt.state));

        return yield* Effect.flip(Auth.use((auth) => auth.completeLogin(attempt.state)));
      }),
    );

    expect(outcome).toBeInstanceOf(LoginExpired);
  });

  it("expire after the attempt TTL", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const attempt = yield* Auth.use((auth) => auth.beginLogin("/"));

        yield* TestClock.adjust(SESSION_POLICY.attemptTtl);

        return yield* Effect.flip(Auth.use((auth) => auth.completeLogin(attempt.state)));
      }),
    );

    expect(outcome).toBeInstanceOf(LoginExpired);
  });
});
