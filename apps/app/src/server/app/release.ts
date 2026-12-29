import { Effect, Fiber } from "effect";

import type { HostEnv } from "../../../hosting/host.ts";
import { declaredActions } from "../business/action/action.ts";
import { DatabaseProbe } from "../foundation/database-probe.ts";
import { paymentsProblem, settingsProblems } from "./settings-rules.ts";

// The readiness check and the scheduled jobs both ask this file, so the two never disagree.
export interface Features {
  readonly signIn: boolean;
  readonly botCheck: boolean;
  readonly email: boolean;
  readonly payments: boolean;
}

// Well below the deadline of a request, so that a slow database is "not ready" and not a failed request.
export const PROBE_MS = 3_000;

// Nothing waits for this fiber after the limit: an interrupted query ends only when the database
// confirms its cancel, which can take seconds more.
export const askDatabase = DatabaseProbe.use((probe) => probe.check).pipe(
  Effect.forkDetach({ startImmediately: true }),
  Effect.flatMap((asked) =>
    Fiber.join(asked).pipe(
      Effect.onInterrupt(() =>
        Effect.forkDetach(Fiber.interrupt(asked), { startImmediately: true }),
      ),
      Effect.timeoutOrElse({
        duration: PROBE_MS,
        orElse: () => Effect.succeed("unreachable" as const),
      }),
    ),
  ),
  Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
);

export type DatabaseState = Effect.Success<typeof askDatabase>;

// Never the value of a setting.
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
