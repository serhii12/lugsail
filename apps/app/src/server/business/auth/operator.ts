// What a person can do from a terminal, and no request can. Only hosting/ may import this file.
import { Effect } from "effect";

import { SessionStore } from "./auth.ts";

// Few enough that one step stays far below the time limit of a statement.
const IN_ONE_STEP = 10_000;

export interface SignedOut {
  readonly sessions: number;
  // The sign-ins that were under way.
  readonly signIns: number;
}

// Ends every session that exists when it starts, and then every sign-in that is under way. Each step is
// safe alone, so after a failure it can run again. A person who signs in while it runs may stay signed in.
// Access tokens of the provider stay valid until they expire.
export const endEverySession: Effect.Effect<SignedOut, never, SessionStore> = Effect.gen(
  function* () {
    const store = yield* SessionStore;
    let sessions = 0;
    let last = IN_ONE_STEP;

    while (last === IN_ONE_STEP) {
      last = yield* store.removeSome(IN_ONE_STEP);
      sessions += last;
    }

    return { sessions, signIns: yield* store.removeAttempts };
  },
).pipe(Effect.withSpan("auth.endEverySession"));
