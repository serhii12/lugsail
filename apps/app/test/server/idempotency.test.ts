// Idempotency-Key over HTTP, on a small app with one POST route. A retry must never run the
// handler twice for one saved answer.
import { Effect, Layer } from "effect";
import { type Context, Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AppEnv } from "../../src/server/app/env.ts";
import { idempotent } from "../../src/server/app/middleware/idempotency.ts";
import { requestServices } from "../../src/server/app/middleware/request-services.ts";
import { wideEvent } from "../../src/server/app/middleware/wide-event.ts";
import { problems } from "../../src/server/app/problem.ts";
import { runEffect } from "../../src/server/app/run-effect.ts";
import { UserId } from "../../src/server/business/auth/auth.ts";
import {
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { memoryServices, testEnv } from "../support/server.ts";

type Handler = (call: number, c: Context<AppEnv>) => Response | Promise<Response>;

const realImmediate = setImmediate;

const STORE_DELAY = "15 millis";

// A store that takes real time, as a database does.
const slowStore = Layer.effect(IdempotencyStore)(
  IdempotencyStore.use((store) =>
    Effect.succeed<IdempotencyContract>({
      claim: (...claim) => Effect.delay(store.claim(...claim), STORE_DELAY),
      complete: (...answer) => Effect.delay(store.complete(...answer), STORE_DELAY),
      release: (...claim) => Effect.delay(store.release(...claim), STORE_DELAY),
    }),
  ),
);

// `handler` gets the number of the call: 1 for the first run.
const setup = (handler: Handler, store = memoryIdempotencyStore()) => {
  const calls = { count: 0 };

  const app = new Hono<AppEnv>()
    .use(wideEvent())
    .use(requestServices(memoryServices(undefined, store)))
    .use(async (c, next) => {
      c.set("principal", { userId: UserId.make(c.req.header("x-user") ?? "ana") });
      await next();
    })
    .post("/things", idempotent, (c) => {
      calls.count += 1;

      return handler(calls.count, c);
    })
    .onError((_error, c) => problems.internal(c));

  const send = (key: string | null, body = "{}", user = "ana", query = "") => {
    const headers = new Headers({ "x-user": user });

    if (key !== null) {
      headers.set("idempotency-key", key);
    }

    return app.request(`/things${query}`, { method: "POST", headers, body }, testEnv());
  };

  return { calls, send };
};

const KEY = "retry-key-0001";

afterEach(() => {
  vi.useRealTimers();
});

describe("Idempotency-Key", () => {
  it.each([null, "short", "has a space in it"])("refuses the key %j", async (key) => {
    const { calls, send } = setup(() => Response.json({}));
    const response = await send(key);

    expect(response.status).toBe(400);
    expect(calls.count).toBe(0);
  });

  it("replays the saved answer on a retry and runs nothing again", async () => {
    const { calls, send } = setup((call) => Response.json({ call }));
    const first = await send(KEY);
    const retry = await send(KEY);

    expect(first.headers.get("idempotent-replayed")).toBeNull();
    expect(retry.status).toBe(200);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");
    expect(await retry.json()).toEqual({ call: 1 });
    expect(calls.count).toBe(1);
  });

  it("replays a 201 with its body, Content-Type, Location and ETag", async () => {
    const { calls, send } = setup(
      (call) =>
        new Response(`{"call":${call}}`, {
          status: 201,
          headers: {
            "Content-Type": "application/vnd.thing+json",
            Location: "/things/1",
            ETag: '"1"',
          },
        }),
    );

    await send(KEY);

    const retry = await send(KEY);

    expect({
      status: retry.status,
      body: await retry.text(),
      type: retry.headers.get("content-type"),
      location: retry.headers.get("location"),
      etag: retry.headers.get("etag"),
    }).toEqual({
      status: 201,
      body: '{"call":1}',
      type: "application/vnd.thing+json",
      location: "/things/1",
      etag: '"1"',
    });
    expect(calls.count).toBe(1);
  });

  it("replays an answer that has no body", async () => {
    const { calls, send } = setup(() => new Response(null, { status: 204 }));

    await send(KEY);

    const retry = await send(KEY);

    expect(retry.status).toBe(204);
    expect(retry.headers.get("content-type")).toBeNull();
    expect(calls.count).toBe(1);
  });

  it.each([303, 404, 409, 422, 429, 503])(
    "runs the handler again after a %i, which is never saved",
    async (status) => {
      const { calls, send } = setup((call) =>
        call === 1 ? new Response("no", { status }) : Response.json({ call }),
      );

      expect((await send(KEY)).status).toBe(status);
      expect(await (await send(KEY)).json()).toEqual({ call: 2 });
      expect(calls.count).toBe(2);
    },
  );

  it("refuses the same key with a different body", async () => {
    const { calls, send } = setup(() => Response.json({}));

    await send(KEY, '{"name":"one"}');

    expect((await send(KEY, '{"name":"two"}')).status).toBe(422);
    expect(calls.count).toBe(1);
  });

  it("refuses the same key with a different query string", async () => {
    const { calls, send } = setup(() => Response.json({}));

    await send(KEY, "{}", "ana", "?dryRun=true");

    expect((await send(KEY, "{}", "ana", "?dryRun=false")).status).toBe(422);
    expect(calls.count).toBe(1);
  });

  it("keeps the keys of two users apart", async () => {
    const { send } = setup((call) => Response.json({ call }));

    await send(KEY, "{}", "ana");

    expect(await (await send(KEY, "{}", "raj")).json()).toEqual({ call: 2 });
  });

  it("answers 409 while the first request still runs", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();

    const { send } = setup(() => {
      entered.resolve();

      return gate.promise;
    });

    const first = send(KEY);

    await entered.promise;

    const second = await send(KEY);

    gate.resolve(Response.json({}));

    expect(second.status).toBe(409);
    expect(second.headers.get("retry-after")).toBe("1");
    expect((await first).status).toBe(200);
  });

  it("frees the key when the handler throws, and hides the reason", async () => {
    const { send } = setup((call) => {
      if (call === 1) {
        throw new Error("hunter2");
      }

      return Response.json({ call });
    });

    const first = await send(KEY);

    expect(first.status).toBe(500);
    expect(await first.text()).not.toContain("hunter2");
    expect(await (await send(KEY)).json()).toEqual({ call: 2 });
  });

  // The first request stops at its own deadline long before. This is a Worker that froze.
  it("lets a retry take over after 30 seconds, and drops the late first answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();

    const { calls, send } = setup((call) => {
      if (call > 1) {
        return Response.json({ call }, { status: 201 });
      }

      entered.resolve();

      return gate.promise;
    });

    const first = send(KEY);

    await entered.promise;
    vi.setSystemTime(29_999);
    expect((await send(KEY)).status).toBe(409);

    vi.setSystemTime(30_000);
    expect(await (await send(KEY)).json()).toEqual({ call: 2 });

    gate.resolve(Response.json({ call: 1 }));
    expect((await first).status).toBe(500);
    expect(await (await send(KEY)).json()).toEqual({ call: 2 });
    expect(calls.count).toBe(2);
  });
});

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

// Hashing a request is real work outside the fake clock, so time moves in small steps.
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

// Sends the first request and waits until its handler runs.
const start = async (first: (c: Context<AppEnv>) => Promise<Response>) => {
  vi.useFakeTimers({ now: 0 });

  const entered = Promise.withResolvers<void>();

  const { calls, send } = setup(
    (call, c) => {
      if (call > 1) {
        return Response.json({ call }, { status: 201 });
      }

      entered.resolve();

      return first(c);
    },
    slowStore.pipe(Layer.provide(memoryIdempotencyStore())),
  );

  const pending = Promise.resolve(send(KEY));

  await settle(entered.promise);

  return { calls, pending, retry: () => settle(Promise.resolve(send(KEY))) };
};

describe("a key at the request deadline, with a store that takes time", () => {
  it("is free again after a handler that stops at 15 seconds", async () => {
    const { calls, pending, retry } = await start(async (c) => {
      await runEffect(c, Effect.never);

      return Response.json({});
    });

    await vi.advanceTimersByTimeAsync(15_100 - Date.now());
    expect((await pending).status).toBe(500);
    expect(await (await retry()).json()).toEqual({ call: 2 });
    expect(calls.count).toBe(2);
  });

  it("keeps an answer that is ready just before the deadline", async () => {
    const { calls, pending, retry } = await start(async () => {
      await sleep(14_995 - Date.now());

      return Response.json({ call: 1 }, { status: 201 });
    });

    await vi.advanceTimersByTimeAsync(15_100 - Date.now());
    expect((await pending).status).toBe(201);

    vi.setSystemTime(31_000);

    const again = await retry();

    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual({ call: 1 });
    expect(calls.count).toBe(1);
  });

  it("starts no handler when the claim took until the deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const store = Layer.effect(IdempotencyStore)(
      IdempotencyStore.use((inner) =>
        Effect.succeed<IdempotencyContract>({
          ...inner,
          claim: (...claim) =>
            Effect.tap(inner.claim(...claim), () => Effect.sync(() => vi.setSystemTime(15_000))),
        }),
      ),
    ).pipe(Layer.provide(memoryIdempotencyStore()));

    const { calls, send } = setup(() => Response.json({}), store);

    expect((await send(KEY)).status).toBe(500);
    expect(calls.count).toBe(0);
  });

  it.each([
    ["answers at 16 seconds", () => sleep(16_000 - Date.now())],
    ["never answers", () => new Promise<void>(() => {})],
  ])(
    "is free again after a handler that %s, and its caller waits no longer",
    async (_name, wait) => {
      const { calls, pending, retry } = await start(async () => {
        await wait();

        return Response.json({ call: 1 }, { status: 201 });
      });

      const answered = vi.fn<() => void>();

      void pending.then(answered);
      await vi.advanceTimersByTimeAsync(14_999 - Date.now());
      expect(answered).not.toHaveBeenCalled();

      // The deadline, and the 15 ms that the store takes to free the key.
      await vi.advanceTimersByTimeAsync(20);
      expect(answered).toHaveBeenCalledOnce();
      expect((await pending).status).toBe(500);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(await (await retry()).json()).toEqual({ call: 2 });
      expect(calls.count).toBe(2);
    },
  );
});
