// Idempotency-Key over HTTP, on a small app with one POST route. A retry must never run the
// handler twice for one saved answer.
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AppEnv } from "../../src/server/app/env.ts";
import { idempotent } from "../../src/server/app/middleware/idempotency.ts";
import { requestServices } from "../../src/server/app/middleware/request-services.ts";
import { wideEvent } from "../../src/server/app/middleware/wide-event.ts";
import { problems } from "../../src/server/app/problem.ts";
import { UserId } from "../../src/server/business/auth/auth.ts";
import { memoryServices, testEnv } from "../support/server.ts";

type Handler = (call: number) => Response | Promise<Response>;

// `handler` gets the number of the call: 1 for the first run.
const setup = (handler: Handler) => {
  const calls = { count: 0 };

  const app = new Hono<AppEnv>()
    .use(wideEvent())
    .use(requestServices(memoryServices()))
    .use(async (c, next) => {
      c.set("principal", { userId: UserId.make(c.req.header("x-user") ?? "ana") });
      await next();
    })
    .post("/things", idempotent, () => {
      calls.count += 1;

      return handler(calls.count);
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

  it("lets a retry take over after 30 seconds, and ignores the late first answer", async () => {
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

    // The first request finishes at last. Its caller gets its answer. Retries do not.
    gate.resolve(Response.json({ call: 1 }));
    expect(await (await first).json()).toEqual({ call: 1 });
    expect(await (await send(KEY)).json()).toEqual({ call: 2 });
    expect(calls.count).toBe(2);
  });
});
