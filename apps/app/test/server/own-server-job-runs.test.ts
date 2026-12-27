import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { envFor, readSettings } from "../../hosting/own-server/env.ts";
import { serverJobs } from "../../hosting/own-server/jobs.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const files = { fetch: () => Promise.resolve(new Response()) };
const settings = readSettings({ DATABASE_URL: "postgres://none" });

// Runs that end only when the test says so.
const setup = () => {
  const runs: Array<PromiseWithResolvers<void>> = [];

  const jobs = serverJobs({
    run: () => {
      const run = Promise.withResolvers<void>();

      runs.push(run);

      return run.promise;
    },
    env: { ...envFor(settings, "production", files), PEER: undefined },
    inTrace: (work) => work(),
  });

  return { ...jobs, runs };
};

it("starts a run at once and then every minute, also while a slow one goes on", async () => {
  const { start, wake, finish, runs } = setup();

  start();
  expect(runs).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(runs).toHaveLength(3);

  runs.forEach(({ resolve }) => resolve());
  await finish();
  wake();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(runs).toHaveLength(3);
});

it("runs five at most after changes, and once more for a change that came meanwhile", async () => {
  const { wake, runs } = setup();

  Array.from({ length: 9 }, wake);
  expect(runs).toHaveLength(5);

  runs[0]?.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveLength(6);

  runs.forEach(({ resolve }) => resolve());
  await vi.advanceTimersByTimeAsync(0);
  expect(runs).toHaveLength(6);
});

it("goes on after a run that breaks", async () => {
  const { start, wake, finish, runs } = setup();

  start();
  wake();
  runs.forEach(({ reject }) => reject(new Error("Broken")));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(runs).toHaveLength(3);

  runs[2]?.resolve();
  await finish();
});
