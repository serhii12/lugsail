import { Cause, Effect, Exit } from "effect";
import type { Context } from "hono";

import { DeadlineExceeded } from "./deadline.ts";
import type { AppEnv } from "./env.ts";
import type { Services } from "./services.ts";

export class UntrustedFailure extends Error {
  override readonly name = "UntrustedFailure";
}

const isTooLate = (c: Context<AppEnv>): boolean => Date.now() >= c.var.deadline;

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
  if (isTooLate(c)) {
    throw new DeadlineExceeded();
  }

  const inTime = Effect.timeoutOrElse(program, {
    duration: c.var.deadline - Date.now(),
    orElse: () => Effect.die(new DeadlineExceeded()),
  });

  return valueOf(await c.var.runtime.runPromiseExit(inTime));
};

// For an action, which may hold an idempotency key. The deadline stops only the parts that say they
// can be interrupted, so an answer that is ready in time is still saved, and a key is still freed.
export const runAction = async <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => {
  if (isTooLate(c)) {
    throw new DeadlineExceeded();
  }

  const exit = await c.var.runtime.runPromiseExit(program, {
    signal: c.var.signal,
    uninterruptible: true,
  });

  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
    throw new DeadlineExceeded();
  }

  return valueOf(exit);
};
