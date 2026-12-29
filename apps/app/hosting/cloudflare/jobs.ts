import type { RunJobs } from "../../src/server/app/jobs.ts";
import type { WakeJobs } from "../../src/server/app/shell.ts";
import type { HostEnv } from "../host.ts";

// A cron run may take 15 minutes, and a step 10. More than 6 calls to other services cannot wait at
// once, and each step may need two.
const TICK = { forMs: 13 * 60_000, atOnce: 3, atMost: 100 };

// Work after a request ends 30 seconds after the answer. It starts before the answer.
const KICK = { forMs: 25_000, atOnce: 1, atMost: 20 };

interface CloudflareJobs<E extends HostEnv> {
  // Runs may overlap, and each job goes to one of them.
  readonly scheduled: (controller: ScheduledController, env: E) => Promise<void>;
  readonly wake: WakeJobs<E>;
}

interface Parts<E extends HostEnv> {
  readonly run: RunJobs<E>;
  // Not ready when the newest migration did not run or the settings are not whole. Its jobs wait
  // for a ready release.
  readonly isReady: (env: E) => Promise<boolean>;
}

export const cloudflareJobs = <E extends HostEnv>({
  run,
  isReady,
}: Parts<E>): CloudflareJobs<E> => {
  const runIfReady = async (env: E, budget: Parameters<RunJobs<E>>[1]): Promise<void> => {
    if (await isReady(env)) {
      await run(env, budget);
    }
  };

  return {
    // A run may start a moment before or after its time.
    scheduled: ({ scheduledTime }, env) => runIfReady(env, { ...TICK, plannedAt: scheduledTime }),
    wake: (env, { executionCtx }) => {
      executionCtx.waitUntil(runIfReady(env, KICK));
    },
  };
};
