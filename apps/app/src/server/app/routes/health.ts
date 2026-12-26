import { Effect } from "effect";
import { Hono } from "hono";

import { DatabaseProbe } from "../../foundation/database-probe.ts";
import type { AppEnv } from "../env.ts";
import { runEffect } from "../run-effect.ts";

// Public, so an answer never says what is wrong. The log does.
export const healthRoutes = new Hono<AppEnv>()
  .get("/live", (c) => c.json({ status: "up" }, 200))
  .get("/ready", async (c) => {
    const state = await runEffect(
      c,
      DatabaseProbe.use((probe) => probe.check).pipe(
        Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
      ),
    );

    c.var.event.set("database", state);

    return state === "ready"
      ? c.json({ status: "ready", version: c.env.VERSION.tag }, 200)
      : c.json({ status: "not ready" }, 503);
  });
