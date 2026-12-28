import { Effect, Result } from "effect";

import type { Action, Call } from "../action.ts";

// Nothing when nobody is known: a public call can be either.
const byOf = ({ user }: Call["caller"]) =>
  user === null ? {} : { "action.by": user.agent === null ? "person" : "software" };

// One span for a run of an action. A refusal is an answer, so it does not mark the span as failed.
export const traced = <A, E extends { readonly code: string }, R>(
  { name }: Action,
  { caller }: Call,
  run: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.result(run).pipe(
    Effect.tap((result) =>
      Effect.annotateCurrentSpan(
        "action.outcome",
        Result.isSuccess(result) ? "ok" : result.failure.code,
      ),
    ),
    Effect.withSpan(
      name,
      { attributes: { "action.name": name, "action.door": caller.door, ...byOf(caller) } },
      { captureStackTrace: false },
    ),
    Effect.flatMap(Effect.fromResult),
  );
