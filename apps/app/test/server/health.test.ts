import { Effect, Layer } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { askDatabase, PROBE_MS } from "../../src/server/app/release.ts";
import {
  DatabaseProbe,
  type DatabaseProbeContract,
} from "../../src/server/foundation/database-probe.ts";
import { memoryServices, testDependencies, testEnv } from "../support/server.ts";

type State = Effect.Success<DatabaseProbeContract["check"]>;

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

// `answer` is what the database says to each probe, in order.
const setup = (answer: (probe: number) => Promise<State>) => {
  const services = memoryServices();
  let probes = 0;

  const probe = Layer.succeed(DatabaseProbe)({
    check: Effect.promise(() => {
      probes += 1;

      return answer(probes);
    }),
  });

  const app = createApp({
    ...testDependencies(),
    services: () => Layer.merge(services(), probe),
  });

  return {
    ask: async (path = "/api/health/ready") => (await app.request(path, {}, testEnv())).status,
    probes: () => probes,
  };
};

it("asks the database once for ten readiness checks in a second, and again after five", async () => {
  const { ask, probes } = setup(() => Promise.resolve("ready"));

  await ask();
  vi.setSystemTime(999);
  expect(new Set(await Promise.all(Array.from({ length: 9 }, () => ask())))).toEqual(
    new Set([200]),
  );
  expect(probes()).toBe(1);

  vi.setSystemTime(5_000);
  await ask();
  expect(probes()).toBe(2);
});

it("gives one kept answer at both addresses, so that they never disagree", async () => {
  const { ask, probes } = setup((probe) =>
    Promise.resolve(probe === 1 ? "ready" : "schema-behind"),
  );

  expect(await ask("/up")).toBe(200);

  vi.setSystemTime(4_999);
  expect([await ask(), await ask("/up")]).toEqual([200, 200]);
  expect(probes()).toBe(1);

  vi.setSystemTime(5_000);
  expect([await ask(), await ask("/up")]).toEqual([503, 503]);
  expect(probes()).toBe(2);
});

it("sees a second after a failed check that the release is ready again", async () => {
  const { ask, probes } = setup((probe) =>
    Promise.resolve(probe === 1 ? "schema-behind" : "ready"),
  );

  expect(await ask()).toBe(503);

  vi.setSystemTime(999);
  expect(await ask()).toBe(503);
  expect(probes()).toBe(1);

  vi.setSystemTime(1_000);
  expect(await ask()).toBe(200);
});

it("asks the database once for ten checks at the same moment on a new instance", async () => {
  const answer = Promise.withResolvers<State>();
  const { ask, probes } = setup(() => answer.promise);
  const asked = Promise.all(Array.from({ length: 10 }, () => ask()));

  await vi.advanceTimersByTimeAsync(200);
  answer.resolve("ready");
  await vi.advanceTimersByTimeAsync(200);

  expect(new Set(await asked)).toEqual(new Set([200]));
  expect(probes()).toBe(1);
});

// What a host may do when a caller goes away: nothing of its request ever runs again.
const askAndGoAway = async (ask: () => Promise<number>) => {
  void ask();
  await vi.advanceTimersByTimeAsync(10);

  const now = Date.now();

  // It also sets the clock back.
  vi.clearAllTimers();
  vi.setSystemTime(now);
};

it("is not ready past five seconds on a database that hangs, whoever goes away", async () => {
  const { ask } = setup((probe) =>
    probe === 1 ? Promise.resolve("ready") : new Promise(() => {}),
  );

  expect(await ask()).toBe(200);

  vi.setSystemTime(5_000);
  await askAndGoAway(ask);
  vi.setSystemTime(7_900);
  await askAndGoAway(ask);
  vi.setSystemTime(10_800);
  await askAndGoAway(ask);

  const last = ask();

  await vi.advanceTimersByTimeAsync(7_000);
  expect(await last).toBe(503);
});

it("probes again when the first one is lost with its request", async () => {
  const { ask, probes } = setup((probe) =>
    probe === 1 ? new Promise(() => {}) : Promise.resolve("ready"),
  );

  await askAndGoAway(ask);

  const next = ask();

  await vi.advanceTimersByTimeAsync(3_100);
  expect(await next).toBe(200);
  expect(probes()).toBe(2);
});

it("answers at its limit, and tells the query that hangs to end without waiting for it", async () => {
  let isTold = false;

  // A query whose cancel the database never confirms.
  const probe = Layer.succeed(DatabaseProbe)({
    check: Effect.never.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          isTold = true;
        }).pipe(Effect.andThen(Effect.never)),
      ),
    ),
  });

  const asked = Effect.runPromise(askDatabase.pipe(Effect.provide(probe)));

  await vi.advanceTimersByTimeAsync(PROBE_MS);
  expect(await asked).toBe("unreachable");
  expect(isTold).toBe(true);
});
