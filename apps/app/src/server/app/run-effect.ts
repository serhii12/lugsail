// app: run a business Effect for one request.
//
// Routes map every trusted error to a response with Effect.catchTags, so the error
// channel reaching this function is `never`. What is left is untrusted: a defect or an
// interruption. It is thrown, logged once by app.onError, and returned as a generic 500.
import { Cause, Effect, Exit, Layer } from "effect";
import type { Context } from "hono";

import type { SessionStore } from "../business/auth/session-store.ts";
import { d1SessionStore } from "../business/auth/stores/d1.ts";
import type { IdempotencyStore } from "../business/idempotency/store.ts";
import { d1IdempotencyStore } from "../business/idempotency/stores/d1.ts";
import type { AppEnv } from "./env.ts";

export type Services = IdempotencyStore | SessionStore;

export class UntrustedFailure extends Error {
  override readonly name = "UntrustedFailure";
}

// Layers are built per request from this request's bindings. Building them is cheap.
export type LayerFactory = (c: Context<AppEnv>) => Layer.Layer<Services>;

export const liveLayers: LayerFactory = (c) =>
  Layer.mergeAll(d1SessionStore(c.env.DB), d1IdempotencyStore(c.env.DB));

// Generic in the result, so typed JSON responses keep their body and status types.
export const runEffect = async <A>(
  c: Context<AppEnv>,
  layers: LayerFactory,
  program: Effect.Effect<A, never, Services>,
): Promise<A> => {
  const exit = await Effect.runPromiseExit(Effect.provide(program, layers(c)));

  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const defect = Cause.squash(exit.cause);

  throw defect instanceof Error ? defect : new UntrustedFailure("The program failed");
};
