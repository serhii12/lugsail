// What a release needs before it may serve, and before its jobs may run. The readiness check and the
// scheduled jobs ask this one place, so the two never disagree.
import { Effect, type Layer } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import { declaredActions } from "../business/action/action.ts";
import { DatabaseProbe } from "../foundation/database-probe.ts";
import { createWideEvent, emitError } from "../foundation/telemetry.ts";
import type { AppServices } from "./services.ts";
import { paymentsProblem, settingsProblems } from "./settings-rules.ts";

// Which features the release turns on. Each one that is on needs its settings whole.
export interface Features {
  readonly signIn: boolean;
  readonly botCheck: boolean;
  readonly email: boolean;
  readonly payments: boolean;
}

// Well below the deadline of a request, so that a slow database is "not ready" and not a failed request.
export const PROBE_MS = 3_000;

export const askDatabase = DatabaseProbe.use((probe) => probe.check).pipe(
  Effect.timeoutOrElse({
    duration: PROBE_MS,
    orElse: () => Effect.succeed("unreachable" as const),
  }),
  Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
);

export type DatabaseState = Effect.Success<typeof askDatabase>;

// Each problem as text for a person. Never the value of a setting.
export const settingsOf = (on: Features, env: HostEnv): ReadonlyArray<string> => {
  const wrong = settingsProblems(env, on);

  const priced = [...declaredActions()].flatMap(({ name, price }) =>
    price === undefined ? [] : [name],
  );

  const prices = paymentsProblem(on.payments, priced);

  return [
    ...[...wrong].map((problem) => problem.join(" ")),
    ...(prices === undefined ? [] : [`PAYMENTS ${prices}`]),
  ];
};

export const settingsText = (problems: ReadonlyArray<string>): string =>
  problems.join(", ") || "ready";

// For a host that runs jobs on a schedule. A release whose newest migration did not run, or whose
// settings are not whole, runs no job. Its jobs stay in the database for a ready release.
export const releaseCheck =
  <E extends HostEnv>(services: (env: E) => Layer.Layer<AppServices>, on: Features) =>
  async (env: E): Promise<boolean> => {
    const problems = settingsOf(on, env);

    const database = await Effect.runPromise(
      askDatabase.pipe(
        Effect.provide(services(env)),
        Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
      ),
    );

    const ready = database === "ready" && problems.length === 0;

    if (!ready) {
      emitError(
        createWideEvent({
          version: env.VERSION.id,
          job_outcome: "not-ready",
          database,
          settings: settingsText(problems),
        }),
      );
    }

    return ready;
  };
