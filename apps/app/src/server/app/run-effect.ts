import { Cause, Effect, Exit } from "effect";
import type { Context } from "hono";

import { DeadlineExceeded, SAVE_MS } from "./deadline.ts";
import type { AppEnv } from "./env.ts";
import type { Services } from "./services.ts";

export class UntrustedFailure extends Error {
  override readonly name = "UntrustedFailure";
}

const runUntil = async <A>(
  c: Context<AppEnv>,
  limit: number,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => {
  const remaining = limit - Date.now();

  if (remaining <= 0) {
    throw new DeadlineExceeded();
  }

  const exit = await c.var.runtime.runPromiseExit(
    Effect.timeoutOrElse(program, {
      duration: remaining,
      orElse: () => Effect.die(new DeadlineExceeded()),
    }),
  );

  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const defect = Cause.squash(exit.cause);

  throw defect instanceof Error ? defect : new UntrustedFailure("The program failed");
};

// The program has no typed error left, so what fails here is a defect. app.onError logs it.
export const runEffect = <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => runUntil(c, c.var.deadline, program);

// Only for the idempotency key of this request: it must be saved or freed after a late answer too.
export const runLastStep = <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => runUntil(c, c.var.deadline + SAVE_MS, program);
