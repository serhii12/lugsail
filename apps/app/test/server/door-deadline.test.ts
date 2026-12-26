import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { boardsApp } from "../support/boards.ts";
import { TENANT } from "../support/calls.ts";
import { memoryServices, signToken, testDependencies, testEnv } from "../support/server.ts";

const realImmediate = setImmediate;

const STORE_DELAY = "15 millis";

// A store that takes real time, as a database does.
const slowStore = () =>
  Layer.effect(IdempotencyStore)(
    IdempotencyStore.use((store) =>
      Effect.succeed<IdempotencyContract>({
        claim: (...claim) => Effect.delay(store.claim(...claim), STORE_DELAY),
        complete: (...answer) => Effect.delay(store.complete(...answer), STORE_DELAY),
        release: (...claim) => Effect.delay(store.release(...claim), STORE_DELAY),
      }),
    ),
  ).pipe(Layer.provide(memoryIdempotencyStore()));

const sleepUntil = (time: number) =>
  Effect.promise(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, time - Date.now());
      }),
  );

// Hashing is real work outside the fake clock, so time moves in small steps.
const settle = async <A>(pending: Promise<A>): Promise<A> => {
  let done = false;

  const watched = pending.finally(() => {
    done = true;
  });

  const step = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(5);
    await new Promise((resolve) => {
      realImmediate(resolve);
    });

    return done ? undefined : step();
  };

  await step();

  return watched;
};

// Sends the first request and waits until its action runs.
const start = async (first: (zero: number) => Effect.Effect<void>) => {
  const authorization = `Bearer ${await signToken("olga")}`;

  vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout"] });

  const zero = Date.now();
  const entered = Promise.withResolvers<void>();

  const { app, runs } = boardsApp(
    { ...testDependencies(), services: memoryServices(undefined, slowStore()) },
    {
      renaming: (run) => {
        entered.resolve();

        return run === 1 ? first(zero) : Effect.void;
      },
    },
  );

  const send = async () =>
    app.request(
      `/api/v1/tenants/${TENANT}/board`,
      {
        method: "PUT",
        headers: {
          authorization,
          "content-type": "application/json",
          "idempotency-key": "retry-key-0001",
        },
        body: '{"name":"New"}',
      },
      testEnv(),
    );

  const pending = send();

  await settle(entered.promise);

  return {
    runs,
    pending,
    retry: () => settle(send()),
    goTo: (time: number) => vi.advanceTimersByTimeAsync(zero + time - Date.now()),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("an idempotency key at the request deadline, with a store that takes time", () => {
  it("is free again after an action that is stopped at 15 seconds", async () => {
    const { runs, pending, retry, goTo } = await start(() => Effect.never);

    await goTo(15_100);
    expect((await pending).status).toBe(500);

    const again = await retry();

    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ name: "New", run: 2 });
    expect(runs.rename).toBe(2);
  });

  it("keeps an answer that is ready just before the deadline", async () => {
    const { runs, pending, retry, goTo } = await start((zero) => sleepUntil(zero + 14_995));

    await goTo(15_100);
    expect((await pending).status).toBe(200);
    expect(await (await retry()).json()).toEqual({ name: "New", run: 1 });
    expect(runs.rename).toBe(1);
  });

  it("stays claimed when the action cannot be stopped, and the request ends at 18 seconds", async () => {
    const { runs, pending, retry, goTo } = await start(() => Effect.uninterruptible(Effect.never));

    const answered = vi.fn<() => void>();

    void pending.then(answered);
    await goTo(17_900);
    expect(answered).not.toHaveBeenCalled();

    await goTo(18_100);
    expect((await pending).status).toBe(500);
    expect((await retry()).status).toBe(409);

    await goTo(31_000);
    expect(await (await retry()).json()).toEqual({ name: "New", run: 2 });
    expect(runs.rename).toBe(2);
  });
});
