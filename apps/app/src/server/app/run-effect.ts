import { Cause, Effect, Exit } from "effect";
import type { Context } from "hono";

import type { AppEnv } from "./env.ts";
import type { Services } from "./services.ts";

export class UntrustedFailure extends Error {
  override readonly name = "UntrustedFailure";
}

class DeadlineExceeded extends Error {
  override readonly name = "DeadlineExceeded";
}

// The program has no typed error left, so what fails here is a defect. app.onError logs it.
export const runEffect = async <A>(
  c: Context<AppEnv>,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => {
  const exit = await c.var.runtime.runPromiseExit(
    Effect.timeoutOrElse(program, {
      duration: Math.max(0, c.var.deadline - Date.now()),
      orElse: () => Effect.die(new DeadlineExceeded("The request ran out of time")),
    }),
  );

  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const defect = Cause.squash(exit.cause);

  throw defect instanceof Error ? defect : new UntrustedFailure("The program failed");
};
