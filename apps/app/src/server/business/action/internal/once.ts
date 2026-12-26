import { Clock, Effect, Exit } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { IdempotencyStore, type KeyOwner, NO_OWNER } from "../../idempotency/idempotency.ts";
import type { Action, Call, GateCode } from "../action.ts";
import type { Admitted } from "./gate.ts";
import { inTime, waitUntil } from "./in-time.ts";
import { Refused } from "./refused.ts";

const KEY = /^[!-~]{8,255}$/u;

// 22 characters of base64url hold 132 bits. A random UUID holds 122, which is enough too.
const STRONG_KEY = /^[\w-]{22,255}$/u;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const RANDOM_UUID = /^.{14}4.{4}[89ab]/iu;

// Of 3 million random UUIDs, none had fewer than 9 different characters.
const MIN_DIFFERENT = 8;

const looksRandom = (key: string): boolean =>
  STRONG_KEY.test(key) &&
  (!UUID.test(key) || RANDOM_UUID.test(key)) &&
  new Set(key.toLowerCase()).size >= MIN_DIFFERENT;

const isUsable = (key: string, owner: KeyOwner): boolean =>
  owner === NO_OWNER ? looksRandom(key) : KEY.test(key);

interface Claimed {
  readonly owner: KeyOwner;
  readonly key: string;
  readonly fingerprint: string;
  readonly deadline: number;
}

// Cannot be interrupted, so the key is always saved or freed, also after the deadline. The claim and
// the work have no such extra time.
const withClaim = <E, R>(
  { owner, key, fingerprint, deadline }: Claimed,
  work: Effect.Effect<string, E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const store = yield* IdempotencyStore;
      const now = yield* Clock.currentTimeMillis;
      // A late claim is kept, so that it is freed below.
      const claim = yield* waitUntil(deadline, store.claim(owner, key, fingerprint, now));

      if (claim.state === "replay") {
        return claim.response.body;
      }

      if (claim.state === "in-progress") {
        return yield* Effect.fail(new Refused("idempotency-key-in-use"));
      }

      if (claim.state === "mismatch") {
        return yield* Effect.fail(new Refused("idempotency-key-reused"));
      }

      const exit = yield* Effect.exit(inTime(deadline, work));

      yield* Exit.isSuccess(exit)
        ? store.complete(owner, key, claim.claimId, {
            status: 200,
            body: exit.value,
            contentType: null,
            location: null,
            etag: null,
          })
        : store.release(owner, key, claim.claimId);

      return yield* exit;
    }),
  );

// Runs the work, or gives the JSON that an earlier run with the same key saved.
export const once = <E, R>(
  { name, allowed, once: isRequired }: Action,
  { caller: { user, membership }, idempotencyKey: key, deadline }: Call,
  { input }: Admitted,
  work: Effect.Effect<string, E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> => {
  if (key === null && isRequired !== true) {
    return inTime(deadline, work);
  }

  const owner = allowed === "anyone" || user === null ? NO_OWNER : user.userId;
  const tenant = allowed === "anyone" || allowed === "signed-in" ? null : membership?.tenantId;

  if (key === null || !isUsable(key, owner)) {
    return Effect.fail(new Refused("idempotency-key-required"));
  }

  return Effect.flatMap(
    Effect.promise(() => sha256Hex(JSON.stringify([name, tenant, input]))),
    (fingerprint) => withClaim({ owner, key, fingerprint, deadline }, work),
  );
};
