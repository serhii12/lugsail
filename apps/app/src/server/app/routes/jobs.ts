import { Hono } from "hono";

import { jobActions } from "../../business/jobs/ready.ts";
import { serve } from "../door.ts";
import type { AppEnv } from "../env.ts";

export const jobRoutes = new Hono<AppEnv>().get(
  "/",
  serve(jobActions.readJob, { query: { id: String }, respond: (c, job) => c.json(job, 200) }),
);
