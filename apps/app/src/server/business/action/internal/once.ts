import { Clock, Effect, Exit } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { IdempotencyStore, type KeyOwner, NO_OWNER } from "../../idempotency/idempotency.ts";
import type { Action, Call, GateCode } from "../action.ts";
import type { Admitted } from "./gate.ts";
import { inTime, waitUntil } from "./in-time.ts";
import { Refused } from "./refused.ts";

const KEY = /^[!-~]{8,255}$/u;

// What crypto.randomUUID() gives (version 4), or version 7. No check can prove that it is random.
const PUBLIC_KEY = /^[\da-f]{8}-[\da-f]{4}-[47][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu;

interface Claimed {
  readonly owner: KeyOwner;
  readonly key: string;
  readonly fingerprint: string;
  readonly deadline: number;
}

interface Answers<E, R> {
  readonly work: Effect.Effect<string, E, R>;
  // Makes the answer of today from the one that was saved.
  readonly again: (saved: string) => Effect.Effect<string>;
}

// Cannot be interrupted, so the key is always saved or freed, also after the deadline. The claim and
// the work have no such extra time.
const withClaim = <E, R>(
  { owner, key, fingerprint, deadline }: Claimed,
  { work, again }: Answers<E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const store = yield* IdempotencyStore;
      const now = yield* Clock.currentTimeMillis;
      // A late claim is kept, so that it is freed below.
      const claim = yield* waitUntil(deadline, store.claim(owner, key, fingerprint, now));

      if (claim.state === "replay") {
        return yield* again(claim.answer);
      }

      if (claim.state === "in-progress") {
        return yield* Effect.fail(new Refused("idempotency-key-in-use"));
      }

      if (claim.state === "mismatch") {
        return yield* Effect.fail(new Refused("idempotency-key-reused"));
      }

      const exit = yield* Effect.exit(inTime(deadline, work));

      yield* Exit.isSuccess(exit)
        ? store.complete(owner, key, claim.claimId, exit.value)
        : store.release(owner, key, claim.claimId);

      return yield* exit;
    }),
  );

// Runs the work, or gives the answer of an earlier run with the same key.
export const once = <E, R>(
  { name, once: isRequired }: Action,
  { idempotencyKey: key, deadline }: Call,
  { caller, input }: Admitted,
  answers: Answers<E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> => {
  if (key === null && isRequired !== true) {
    return inTime(deadline, answers.work);
  }

  const owner = "user" in caller ? caller.user.userId : NO_OWNER;
  const tenant = "membership" in caller ? caller.membership.tenantId : null;

  if (key === null || !(owner === NO_OWNER ? PUBLIC_KEY : KEY).test(key)) {
    return Effect.fail(new Refused("idempotency-key-required"));
  }

  return Effect.flatMap(
    Effect.promise(() => sha256Hex(JSON.stringify([name, tenant, input]))),
    (fingerprint) => withClaim({ owner, key, fingerprint, deadline }, answers),
  );
};
