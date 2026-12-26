// app: liveness and readiness. Public, minimal, no config or dependency detail in the body.
import { Hono } from "hono";

import type { AppEnv } from "../env.ts";

export const healthRoutes = new Hono<AppEnv>()
  // Alive: the isolate answers. Checks nothing external.
  .get("/live", (c) => c.json({ status: "up" }, 200))
  // Ready: the database answers. Failure means "send traffic elsewhere", not "restart".
  .get("/ready", async (c) => {
    const ready = await c.env.DB.prepare("SELECT 1")
      .first()
      .then(
        () => true,
        () => false,
      );

    return ready ? c.json({ status: "ready" }, 200) : c.json({ status: "not ready" }, 503);
  });
