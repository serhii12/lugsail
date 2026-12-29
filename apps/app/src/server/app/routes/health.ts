import { Clock, Effect } from "effect";
import { type Context, Hono } from "hono";

import type { AppEnv } from "../env.ts";
import {
  askDatabase,
  type DatabaseState,
  type Features,
  PROBE_MS,
  settingsOf,
  settingsText,
} from "../release.ts";
import { runEffect } from "../run-effect.ts";
import type { AppDependencies } from "../shell.ts";

type Needs = Pick<AppDependencies, "signIn" | "botCheck" | "email" | "payments">;

// No limit may refuse the host, so each instance keeps the last answer: a flood costs one probe in
// five seconds.
const READY_MS = 5_000;
const NOT_READY_MS = 1_000;

const LOOK_MS = 50;

const askSometimes = () => {
  let last: { readonly state: DatabaseState; readonly until: number } | null = null;
  let probeEnds = 0;

  const ask: typeof askDatabase = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (last !== null && now < last.until) {
      return last.state;
    }

    // Never wait on the probe of another call: a host can drop it together with its request. The
    // next call takes over at `probeEnds`.
    if (now < probeEnds) {
      yield* Effect.sleep(LOOK_MS);

      return yield* ask;
    }

    probeEnds = now + PROBE_MS;

    const state = yield* askDatabase;
    const answered = yield* Clock.currentTimeMillis;

    last = { state, until: answered + (state === "ready" ? READY_MS : NOT_READY_MS) };
    probeEnds = 0;

    return state;
  });

  return ask;
};

// The answers are public, so they never say what is wrong. The log and the trace do. One for the
// whole app, because each keeps an answer of its own.
export const readinessOf = ({ signIn, botCheck, email, payments }: Needs) => {
  const on: Features = {
    signIn: signIn !== null,
    botCheck: botCheck !== null,
    email: email !== null,
    payments: payments !== null,
  };

  const databaseState = askSometimes();

  return async (c: Context<AppEnv>) => {
    const problems = settingsOf(on, c.env);
    const settings = settingsText(problems);

    const database = await runEffect(
      c,
      databaseState.pipe(
        Effect.tap((state) => Effect.annotateCurrentSpan({ database: state, settings })),
        Effect.withSpan("readiness"),
      ),
    );

    c.set("unanswered", database === "unreachable");
    c.var.event.set("database", database);
    c.var.event.set("settings", settings);

    return { database: database === "ready", settings: problems.length === 0 };
  };
};

export type Readiness = ReturnType<typeof readinessOf>;

export const healthRoutes = (readiness: Readiness) =>
  new Hono<AppEnv>()
    .get("/live", (c) => c.json({ status: "up" }, 200))
    .get("/ready", async (c) => {
      const ready = await readiness(c);

      return ready.database && ready.settings
        ? c.json({ status: "ready", version: c.env.VERSION.tag }, 200)
        : c.json({ status: "not ready" }, 503);
    });
