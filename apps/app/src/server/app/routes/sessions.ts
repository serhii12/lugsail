import { Hono } from "hono";

import { auth } from "../../business/auth/ready.ts";
import { forgetSession } from "../browser.ts";
import { serve } from "../door.ts";
import type { AppEnv } from "../env.ts";

export const sessionRoutes = new Hono<AppEnv>().delete(
  "/",
  serve(auth.signOutEverywhere, {
    respond: (c) => {
      forgetSession(c);

      return c.body(null, 204);
    },
  }),
);
