import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  CLAIM_LAPSE_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { boardsApp, type Plans } from "../support/boards.ts";
import { TENANT } from "../support/calls.ts";
import { memoryServices, signToken, testDependencies, testEnv } from "../support/server.ts";

const realImmediate = setImmediate;

const STORE_DELAY = "15 millis";

const waiting = { calls: 0 };

const afterWait = <A, E>(answer: Effect.Effect<A, E>) =>
  Effect.andThen(
    Effect.acquireUseRelease(
      Effect.sync(() => {
        waiting.calls += 1;
      }),
      () => Effect.sleep(STORE_DELAY),
      () =>
        Effect.sync(() => {
          waiting.calls -= 1;
        }),
    ),
    answer,
  );

const slowStore = () =>
  Layer.effect(IdempotencyStore)(
    IdempotencyStore.use((store) =>
      Effect.succeed<IdempotencyContract>({
        claim: (...claim) => afterWait(store.claim(...claim)),
        complete: (...answer) => afterWait(store.complete(...answer)),
        release: (...claim) => afterWait(store.release(...claim)),
        purge: store.purge,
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

// Hashing is real work outside the fake clock. Time moves only while the store waits: on a slow
// machine the hashing alone would bring the deadline.
const settle = async <A>(pending: Promise<A>): Promise<A> => {
  let done = false;

  const watched = pending.finally(() => {
    done = true;
  });

  const step = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(waiting.calls > 0 ? 5 : 0);
    await new Promise((resolve) => {
      realImmediate(resolve);
    });

    return done ? undefined : step();
  };

  await step();

  return watched;
};

const rename = (app: ReturnType<typeof boardsApp>["app"], authorization: string) =>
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

  const send = async () => rename(app, authorization);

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
  it.each([
    ["never answers", () => Effect.never],
    ["answers at 16 seconds", (zero: number) => sleepUntil(zero + 16_000)],
    ["cannot be stopped", () => Effect.uninterruptible(Effect.never)],
    [
      "cannot be stopped and answers at 16 seconds",
      (zero: number) => Effect.uninterruptible(sleepUntil(zero + 16_000)),
    ],
  ])(
    "stays taken until it lapses after an action that %s, and its caller waits no longer",
    async (_name, first) => {
      const { runs, pending, retry, goTo } = await start(first);
      const answered = vi.fn<() => void>();

      void pending.then(answered);
      await goTo(14_999);
      expect(answered).not.toHaveBeenCalled();

      await goTo(15_020);
      expect(answered).toHaveBeenCalledOnce();
      expect((await pending).status).toBe(500);

      await goTo(17_000);
      expect((await retry()).status).toBe(409);
      expect(runs.rename).toBe(1);

      // From now, not from the start: on a slow machine the claim is made later than that.
      await vi.advanceTimersByTimeAsync(CLAIM_LAPSE_MS);
      expect(await (await retry()).json()).toEqual({ name: "New", run: 2 });
      expect(await (await retry()).json()).toEqual({ name: "New", run: 2 });
      expect(runs.rename).toBe(2);
    },
  );

  it("keeps an answer that is ready just before the deadline", async () => {
    const { runs, pending, retry, goTo } = await start((zero) => sleepUntil(zero + 14_995));

    await goTo(15_100);
    expect((await pending).status).toBe(200);
    expect(await (await retry()).json()).toEqual({ name: "New", run: 1 });
    expect(runs.rename).toBe(1);
  });
});

describe("a store that hangs", () => {
  it("does not keep the caller past the deadline when it gives no claim", async () => {
    const claimed = Promise.withResolvers<void>();

    const store = Layer.effect(IdempotencyStore)(
      IdempotencyStore.use((inner) =>
        Effect.succeed<IdempotencyContract>({
          ...inner,
          claim: () => Effect.andThen(Effect.sync(claimed.resolve), Effect.never),
        }),
      ),
    ).pipe(Layer.provide(memoryIdempotencyStore()));

    const authorization = `Bearer ${await signToken("olga")}`;

    const { app, runs } = boardsApp({
      ...testDependencies(),
      services: memoryServices(undefined, store),
    });

    vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout"] });

    const answered = vi.fn<(response: Response) => void>();
    const pending = Promise.resolve(rename(app, authorization)).then(answered);

    await settle(claimed.promise);
    await vi.advanceTimersByTimeAsync(15_010);
    expect(answered.mock.lastCall?.[0].status).toBe(500);
    expect(runs.rename).toBe(0);
    await pending;
  });
});

const jump = (milliseconds: number) =>
  Effect.sync(() => {
    vi.setSystemTime(Date.now() + milliseconds);
  });

const setup = async (renaming: Plans["renaming"], store = memoryIdempotencyStore()) => {
  const authorization = `Bearer ${await signToken("olga")}`;

  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });

  const { app, runs } = boardsApp(
    { ...testDependencies(), services: memoryServices(undefined, store) },
    renaming === undefined ? {} : { renaming },
  );

  return { runs, send: async () => rename(app, authorization) };
};

describe("the clock at the deadline, when the timer is late", () => {
  it("does not save a late answer as a success", async () => {
    const { runs, send } = await setup((run) => (run === 1 ? jump(15_001) : Effect.void));

    expect((await send()).status).toBe(500);
    expect((await send()).status).toBe(409);
    expect(runs.rename).toBe(1);
  });

  it("starts no action when the claim took until the deadline, and frees the key", async () => {
    let wait = 15_000;

    const slowClaim = Layer.effect(IdempotencyStore)(
      IdempotencyStore.use((store) =>
        Effect.succeed<IdempotencyContract>({
          ...store,
          claim: (...claim) =>
            Effect.tap(store.claim(...claim), () => {
              const late = jump(wait);

              wait = 0;

              return late;
            }),
        }),
      ),
    ).pipe(Layer.provide(memoryIdempotencyStore()));

    const { runs, send } = await setup(undefined, slowClaim);

    expect((await send()).status).toBe(500);
    expect(runs.rename).toBe(0);
    expect(await (await send()).json()).toEqual({ name: "New", run: 1 });
  });
});
