import { Cause, Effect, Exit } from "effect";
import type { Context } from "hono";

import { DeadlineExceeded } from "../foundation/deadline-exceeded.ts";
import type { AppEnv } from "./env.ts";
import type { Services } from "./services.ts";

class UntrustedFailure extends Error {
  override readonly name = "UntrustedFailure";
}

const valueOf = <A>(exit: Exit.Exit<A>): A => {
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const defect = Cause.squash(exit.cause);

  throw defect instanceof Error ? defect : new UntrustedFailure("The program failed");
};

// The program has no typed error left, so what fails here is a defect. app.onError logs it.
export const runEffect = async <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => {
  if (Date.now() >= c.var.deadline) {
    throw new DeadlineExceeded();
  }

  const inTime = Effect.timeoutOrElse(program, {
    duration: c.var.deadline - Date.now(),
    orElse: () => Effect.die(new DeadlineExceeded()),
  });

  return valueOf(await c.var.runtime.runPromiseExit(inTime));
};

// For an action. The gate stops it at the deadline, and may then need a moment to free its key.
export const runAction = async <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => valueOf(await c.var.runtime.runPromiseExit(program));
