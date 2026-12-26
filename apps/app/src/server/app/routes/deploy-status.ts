import { Hono } from "hono";

import type { AppEnv } from "../env.ts";
import { type Needs, readinessOf } from "./health.ts";

// What a deploy kit asks, at the addresses that it knows.
export const deployStatusRoutes = (needs: Needs) => {
  const readiness = readinessOf(needs);

  return (
    new Hono<AppEnv>()
      // 200 when the database answers, has the newest migration of this build and gives the app a safe
      // role. A kit also tests an image with no other setting, so a wrong one is only in the log here.
      .get("/up", async (c) => {
        const { database } = await readiness(c);

        return database ? c.json({ status: "up" }, 200) : c.json({ status: "not ready" }, 503);
      })
      .get("/version.json", (c) => c.json({ sha: c.env.VERSION.tag }, 200))
  );
};
