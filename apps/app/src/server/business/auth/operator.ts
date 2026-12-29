import { Effect } from "effect";

import { SessionStore } from "./auth.ts";

// Few enough that one step stays far below the time limit of a statement.
const IN_ONE_STEP = 1_000;

export interface SignedOut {
  readonly sessions: number;
  readonly signIns: number;
}

// In this order, no waiting sign-in can end in a session behind the last step. A callback that
// already runs can still finish, and access tokens stay valid until they expire.
export const endEverySession: Effect.Effect<SignedOut, never, SessionStore> = Effect.gen(
  function* () {
    const store = yield* SessionStore;
    const signIns = yield* store.removeAttempts;
    let sessions = 0;
    let last = IN_ONE_STEP;

    while (last === IN_ONE_STEP) {
      last = yield* store.removeSome(IN_ONE_STEP);
      sessions += last;
    }

    return { sessions, signIns };
  },
).pipe(Effect.withSpan("auth.endEverySession"));
