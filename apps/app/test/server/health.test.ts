import { Effect, Layer } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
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
    ask: async () => (await app.request("/api/health/ready", {}, testEnv())).status,
    probes: () => probes,
  };
};

it("asks the database once for ten readiness checks in a second, and again after five", async () => {
  const { ask, probes } = setup(() => Promise.resolve("ready"));

  await ask();
  vi.setSystemTime(999);
  expect(new Set(await Promise.all(Array.from({ length: 9 }, ask)))).toEqual(new Set([200]));
  expect(probes()).toBe(1);

  vi.setSystemTime(5_000);
  await ask();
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

it("gives the last answer while one slow probe runs, and probes again if that one is lost", async () => {
  const { ask, probes } = setup((probe) =>
    probe === 2 ? new Promise(() => {}) : Promise.resolve("ready"),
  );

  await ask();
  vi.setSystemTime(5_000);

  void ask();
  await vi.waitFor(() => expect(probes()).toBe(2));
  expect([await ask(), await ask()]).toEqual([200, 200]);
  expect(probes()).toBe(2);

  vi.setSystemTime(8_000);
  await ask();
  expect(probes()).toBe(3);
});
