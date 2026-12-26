// Session timeouts on a test clock. No waiting, no Date mocks.
import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";

import { LoginExpired } from "../../src/server/business/auth/errors.ts";
import { type Principal, UserId } from "../../src/server/business/auth/principal.ts";
import {
  beginLogin,
  completeLogin,
  resolveSession,
  SESSION_POLICY,
  startSession,
} from "../../src/server/business/auth/session.ts";
import { memorySessionStore } from "../../src/server/business/auth/stores/memory.ts";

const ana: Principal = { userId: UserId.make("ana") };

const run = <A, E>(
  program: Effect.Effect<A, E, Layer.Success<ReturnType<typeof memorySessionStore>>>,
) =>
  Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(memorySessionStore(), TestClock.layer()))),
  );

const isActive = (token: string) => resolveSession(token).pipe(Effect.map(Option.isSome));

describe("session timeouts", () => {
  it("ends a session after the idle timeout", async () => {
    const active = await run(
      Effect.gen(function* () {
        const token = yield* startSession(ana);

        yield* TestClock.adjust(SESSION_POLICY.idleTimeout);

        return yield* isActive(token);
      }),
    );

    expect(active).toBe(false);
  });

  it("keeps an active session alive past one idle window", async () => {
    const active = await run(
      Effect.gen(function* () {
        const token = yield* startSession(ana);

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
        const token = yield* startSession(ana);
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

describe("login attempts", () => {
  it("can be completed once", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const attempt = yield* beginLogin("/");

        yield* completeLogin(attempt.state);

        return yield* Effect.flip(completeLogin(attempt.state));
      }),
    );

    expect(outcome).toBeInstanceOf(LoginExpired);
  });

  it("expire after the attempt TTL", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const attempt = yield* beginLogin("/");

        yield* TestClock.adjust(SESSION_POLICY.attemptTtl);

        return yield* Effect.flip(completeLogin(attempt.state));
      }),
    );

    expect(outcome).toBeInstanceOf(LoginExpired);
  });
});
