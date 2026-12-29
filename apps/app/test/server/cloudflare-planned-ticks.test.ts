import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { cloudflareJobs } from "../../hosting/cloudflare/jobs.ts";
import { createJobRunner, readyJobs, type RunJobs } from "../../src/server/app/jobs.ts";
import { withEnv } from "../support/jobs.ts";
import { captureEvents } from "../support/logs.ts";
import { memoryServices } from "../support/server.ts";

const at = (hour: number, afterMs = 0): number => Date.UTC(2026, 11, 26, hour) + afterMs;

const hourly = readyJobs.flatMap(({ job: { name, everyMinutes } }) =>
  everyMinutes === 60 && name !== "repair_orders" ? [name] : [],
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const start = (run: RunJobs) => {
  const jobs = cloudflareJobs({ run, isReady: () => Promise.resolve(true) });

  return {
    tick: (scheduledTime: number) =>
      withEnv((env) =>
        jobs.scheduled({ cron: "* * * * *", scheduledTime, noRetry: () => {} }, env),
      ),
    wake: () =>
      withEnv(async (env) => {
        const background: Promise<unknown>[] = [];

        const executionCtx = {
          waitUntil: (work: Promise<unknown>) => void background.push(work),
          passThroughOnException: () => {},
          props: {},
        };

        jobs.wake(env, { executionCtx });
        await Promise.all(background);
      }),
  };
};

describe("a cron tick on Cloudflare", () => {
  it("counts for the period that it was planned for, not for the time that it came", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    const events = captureEvents();
    const services = memoryServices();
    const host = { services, email: null, payments: null, tracing: null };
    const { tick, wake } = start(createJobRunner(host, readyJobs));

    const runsAfter = async (clock: number, run: () => Promise<void>) => {
      vi.setSystemTime(clock);
      await run();

      return hourly.map((name) => events.text().split(`"job_name":"${name}"`).length - 1);
    };

    const each = (count: number) => hourly.map(() => count);

    expect(hourly.length).toBeGreaterThan(0);
    expect(await runsAfter(at(9), () => tick(at(9)))).toEqual(each(1));
    expect(await runsAfter(at(10, -1), () => tick(at(10)))).toEqual(each(2));
    expect(await runsAfter(at(10, 5_000), () => tick(at(10)))).toEqual(each(2));
    expect(await runsAfter(at(10, 6_000), wake)).toEqual(each(2));
    expect(await runsAfter(at(12, 1), () => tick(at(11)))).toEqual(each(3));
    expect(await runsAfter(at(12, 2), () => tick(at(12)))).toEqual(each(4));
  });

  it("hands on its planned time, and a run after a request hands on none", async () => {
    const run = vi.fn<RunJobs>(() => Promise.resolve());
    const { tick, wake } = start(run);

    await tick(at(9));
    await wake();

    expect(run.mock.calls.map(([, budget]) => budget.plannedAt)).toEqual([at(9), undefined]);
  });
});
