import { Hono } from "hono";

import { jobs } from "../../business/jobs/ready.ts";
import { serve } from "../door.ts";
import type { AppEnv } from "../env.ts";

export const jobRoutes = new Hono<AppEnv>().get(
  "/",
  serve(jobs.readJob, { query: { id: String }, respond: (c, job) => c.json(job, 200) }),
);
