import { Hono } from "hono";

import type { AppEnv } from "../../src/server/app/env.ts";
import type { RunJobs } from "../../src/server/app/jobs.ts";
import type { Budget } from "../../src/server/business/jobs/jobs.ts";
import { testEnv } from "./server.ts";

export const BUDGET: Budget = {
  forMs: 600_000,
  atOnce: 3,
  atMost: 100,
  maxRunning: 100,
  tell: () => {},
};

// One run, as a schedule starts it.
export const runOnce = async (run: RunJobs): Promise<void> => {
  const app = new Hono<AppEnv>().get("/", async (c) => {
    await run(c.env, BUDGET);

    return c.body(null, 204);
  });

  await app.request("/", {}, testEnv());
};
