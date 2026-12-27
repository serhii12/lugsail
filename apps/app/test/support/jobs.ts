import { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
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

// Calls something with the environment of a host. Only a request has one here.
export const withEnv = async <A>(
  use: (env: HostEnv) => Promise<A>,
  extra: Partial<HostEnv> = {},
): Promise<A> => {
  const answer = Promise.withResolvers<A>();

  const app = new Hono<AppEnv>().get("/", (c) => {
    use(c.env).then(answer.resolve, answer.reject);

    return c.body(null, 204);
  });

  await app.request("/", {}, { ...testEnv(), ...extra });

  return answer.promise;
};

// One run, as a schedule starts it.
export const runOnce = (run: RunJobs, extra: Partial<HostEnv> = {}): Promise<void> =>
  withEnv((env) => run(env, BUDGET), extra);
