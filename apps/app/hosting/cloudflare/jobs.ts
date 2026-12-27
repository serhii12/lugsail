import type { RunJobs } from "../../src/server/app/jobs.ts";
import type { WakeJobs } from "../../src/server/app/shell.ts";
import type { HostEnv } from "../host.ts";

// A cron run may take 15 minutes. This leaves room for a step of 10 minutes that starts a little late.
// More than 6 calls to other services cannot wait at once, and each step may need two.
const TICK = { forMs: 13 * 60_000, atOnce: 3, atMost: 100 };

// Work after a request ends 30 seconds after the answer. It starts before the answer.
const KICK = { forMs: 25_000, atOnce: 1, atMost: 20 };

interface CloudflareJobs<E extends HostEnv> {
  // For the cron trigger. Runs may overlap, and each job goes to one of them.
  readonly scheduled: (controller: ScheduledController, env: E) => Promise<void>;
  readonly wake: WakeJobs<E>;
}

interface Parts<E extends HostEnv> {
  readonly run: RunJobs<E>;
  // False for a release whose newest migration did not run, or whose settings are not whole. Its
  // jobs wait in the database until a ready release runs them.
  readonly isReady: (env: E) => Promise<boolean>;
}

export const cloudflareJobs = <E extends HostEnv>({
  run,
  isReady,
}: Parts<E>): CloudflareJobs<E> => {
  const runIfReady = async (env: E, budget: typeof TICK): Promise<void> => {
    if (await isReady(env)) {
      await run(env, budget);
    }
  };

  return {
    scheduled: (_controller, env) => runIfReady(env, TICK),
    wake: (env, { executionCtx }) => {
      executionCtx.waitUntil(runIfReady(env, KICK));
    },
  };
};
