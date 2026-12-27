// What a person can do from a terminal, and no request can. Only hosting/ may import this file.
import { Effect } from "effect";

import { SessionStore } from "./auth.ts";

// Few enough that one step stays far below the time limit of a statement.
const IN_ONE_STEP = 10_000;

export interface SignedOut {
  readonly sessions: number;
  // The ones that waited for the person to come back from the provider.
  readonly signIns: number;
}

// Clears every sign-in that waits, and then ends every session. In this order, no waiting sign-in can end
// in a session behind the last step. Each step is safe alone, so after a failure it can run again. A
// callback that already runs can still finish, and access tokens stay valid until they expire.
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
