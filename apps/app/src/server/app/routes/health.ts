import { Clock, Effect } from "effect";
import { Hono } from "hono";

import { DatabaseProbe } from "../../foundation/database-probe.ts";
import type { AppEnv } from "../env.ts";
import { runEffect } from "../run-effect.ts";
import { settingsProblems } from "../settings-rules.ts";
import type { AppDependencies } from "../shell.ts";

type Needs = Pick<AppDependencies, "signIn" | "botCheck">;

// Well below the deadline of a request, so that a slow database is "not ready" and not a failed request.
const PROBE_MS = 3_000;

// Anyone may ask, and no limit may refuse the host. So each instance keeps the last answer: long
// enough that a flood costs one probe in five seconds, short enough that a host soon sees a change.
const READY_MS = 5_000;
const NOT_READY_MS = 1_000;

const askDatabase = DatabaseProbe.use((probe) => probe.check).pipe(
  Effect.timeoutOrElse({
    duration: PROBE_MS,
    orElse: () => Effect.succeed("unreachable" as const),
  }),
  Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
);

const askSometimes = () => {
  let last: { readonly state: Effect.Success<typeof askDatabase>; readonly until: number } | null =
    null;

  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (last !== null && now < last.until) {
      return last.state;
    }

    // Until this probe ends, the others get the last answer. They never wait for it, because Workers
    // can drop it together with its request.
    if (last !== null) {
      last = { ...last, until: now + PROBE_MS };
    }

    const state = yield* askDatabase;
    const answered = yield* Clock.currentTimeMillis;

    last = { state, until: answered + (state === "ready" ? READY_MS : NOT_READY_MS) };

    return state;
  });
};

// Public, so an answer never says what is wrong. The log and the trace do.
export const healthRoutes = ({ signIn, botCheck }: Needs) => {
  const databaseState = askSometimes();

  return new Hono<AppEnv>()
    .get("/live", (c) => c.json({ status: "up" }, 200))
    .get("/ready", async (c) => {
      const wrong = settingsProblems(c.env, {
        signIn: signIn !== null,
        botCheck: botCheck !== null,
      });

      const settings = [...wrong].map((problem) => problem.join(" ")).join(", ") || "ready";

      const database = await runEffect(
        c,
        databaseState.pipe(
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
};
