import { Effect, Layer } from "effect";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AppEnv } from "../../src/server/app/env.ts";
import { requestServices } from "../../src/server/app/middleware/request-services.ts";
import { wideEvent } from "../../src/server/app/middleware/wide-event.ts";
import { runEffect } from "../../src/server/app/run-effect.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { memoryServices, testEnv } from "../support/server.ts";

const check = DatabaseProbe.use((probe) => probe.check("0001_test.sql"));

afterEach(() => {
  vi.useRealTimers();
});

// Records when a request opens and closes its services.
const tracked = (
  log: string[],
  probe: Effect.Effect<"ready">,
  close: Effect.Effect<void> = Effect.void,
): ServicesFactory => {
  const memory = memoryServices();

  return (env) =>
    Layer.merge(
      memory(env),
      Layer.effect(DatabaseProbe)(
        Effect.acquireRelease(
          Effect.sync(() => {
            log.push("open");

            return { check: () => probe };
          }),
          () =>
            Effect.andThen(
              Effect.sync(() => log.push("close")),
              close,
            ),
        ),
      ),
    );
};

const appWith = (services: ServicesFactory) =>
  new Hono<AppEnv>()
    .use(wideEvent())
    .use(requestServices(services))
    .get("/twice", async (c) => {
      await runEffect(c, check);

      return c.text(await runEffect(c, check));
    })
    .get("/crash", async (c) => {
      await runEffect(c, check);

      throw new Error("after the query");
    })
    .get("/late", async (c) => {
      vi.setSystemTime(Date.now() + 15_000);

      return c.text(await runEffect(c, check));
    })
    .get("/no-database", (c) => c.text("ok"))
    .onError((error, c) => c.text(error.name, 500));

describe("services of a request", () => {
  it.each([
    ["shares them within the request", "/twice", ["open", "close"]],
    ["closes them after a crash", "/crash", ["open", "close"]],
    ["never opens them when no code asks", "/no-database", []],
  ])("%s", async (_name, path, expected) => {
    const log: string[] = [];

    await appWith(tracked(log, Effect.succeed("ready"))).request(path, {}, testEnv());

    expect(log).toEqual(expected);
  });

  it("are new for each request", async () => {
    const log: string[] = [];
    const app = appWith(tracked(log, Effect.succeed("ready")));

    await app.request("/twice", {}, testEnv());
    await app.request("/twice", {}, testEnv());

    expect(log).toEqual(["open", "close", "open", "close"]);
  });

  it("start no work after the request deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const log: string[] = [];

    const probe = Effect.sync(() => {
      log.push("query");

      return "ready" as const;
    });

    const response = await appWith(tracked(log, probe)).request("/late", {}, testEnv());

    expect(await response.text()).toBe("DeadlineExceeded");
    expect(log).toEqual([]);
  });

  it("stop at the request deadline when the database never answers", async () => {
    vi.useFakeTimers();

    const log: string[] = [];
    const pending = appWith(tracked(log, Effect.never)).request("/twice", {}, testEnv());

    await vi.advanceTimersByTimeAsync(14_999);
    expect(log).toEqual(["open"]);

    await vi.advanceTimersByTimeAsync(1);

    const response = await pending;

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("DeadlineExceeded");
    expect(log).toEqual(["open", "close"]);
  });

  it.each([
    ["the database hangs too", Effect.never, 500],
    ["the answer is ready", Effect.succeed("ready" as const), 200],
  ])(
    "never hold the answer past the deadline when closing hangs and %s",
    async (_name, probe, status) => {
      vi.useFakeTimers();

      const answered = vi.fn<() => void>();

      const pending = Promise.resolve(
        appWith(tracked([], probe, Effect.never)).request("/twice", {}, testEnv()),
      );

      void pending.then(answered);
      await vi.advanceTimersByTimeAsync(15_000);

      expect(answered).toHaveBeenCalledOnce();
      expect((await pending).status).toBe(status);
    },
  );
});
