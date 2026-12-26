import { Effect } from "effect";
import { Hono } from "hono";

import { DatabaseProbe } from "../../foundation/database-probe.ts";
import type { AppEnv } from "../env.ts";
import { runEffect } from "../run-effect.ts";
import { settingsProblems } from "../settings-rules.ts";
import type { AppDependencies } from "../shell.ts";

type Needs = Pick<AppDependencies, "signIn" | "botCheck" | "email">;

// Well below the deadline of a request, so that a slow database is "not ready" and not a failed request.
const PROBE_MS = 3_000;

const askDatabase = DatabaseProbe.use((probe) => probe.check).pipe(
  Effect.timeoutOrElse({
    duration: PROBE_MS,
    orElse: () => Effect.succeed("unreachable" as const),
  }),
  Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
);

// Public, so an answer never says what is wrong. The log and the trace do.
export const healthRoutes = ({ signIn, botCheck, email }: Needs) =>
  new Hono<AppEnv>()
    .get("/live", (c) => c.json({ status: "up" }, 200))
    .get("/ready", async (c) => {
      const wrong = settingsProblems(c.env, {
        signIn: signIn !== null,
        botCheck: botCheck !== null,
        email: email !== null,
      });

      const settings = [...wrong].map((problem) => problem.join(" ")).join(", ") || "ready";

      const database = await runEffect(
        c,
        askDatabase.pipe(
          Effect.tap((state) => Effect.annotateCurrentSpan({ database: state, settings })),
          Effect.withSpan("readiness"),
        ),
      );

      c.var.event.set("database", database);
      c.var.event.set("settings", settings);

      return database === "ready" && wrong.size === 0
        ? c.json({ status: "ready", version: c.env.VERSION.tag }, 200)
        : c.json({ status: "not ready" }, 503);
    });
