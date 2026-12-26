import { Clock, Effect, Exit } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { IdempotencyStore, type KeyOwner, NO_OWNER } from "../../idempotency/idempotency.ts";
import type { Action, Call, GateCode } from "../action.ts";
import type { Admitted } from "./gate.ts";
import { Refused } from "./refused.ts";

const KEY = /^[!-~]{8,255}$/u;

// 128 bits are 22 characters of base64url. A UUID is longer but has only 122 random bits.
const STRONG_KEY = /^[\w-]{22,255}$/u;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;

const isUsable = (key: string, owner: KeyOwner): boolean =>
  owner === NO_OWNER ? STRONG_KEY.test(key) && !UUID.test(key) : KEY.test(key);

interface Claimed {
  readonly owner: KeyOwner;
  readonly key: string;
  readonly fingerprint: string;
}

// The claim and what follows the work cannot be interrupted, so the key is always saved or freed.
const withClaim = <E, R>(
  { owner, key, fingerprint }: Claimed,
  work: Effect.Effect<string, E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const store = yield* IdempotencyStore;
      const claim = yield* store.claim(owner, key, fingerprint, yield* Clock.currentTimeMillis);

      if (claim.state === "replay") {
        return claim.response.body;
      }

      if (claim.state === "in-progress") {
        return yield* Effect.fail(new Refused("idempotency-key-in-use"));
      }

      if (claim.state === "mismatch") {
        return yield* Effect.fail(new Refused("idempotency-key-reused"));
      }

      const exit = yield* Effect.exit(Effect.interruptible(work));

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
  { caller: { user, membership }, idempotencyKey: key }: Call,
  { input }: Admitted,
  work: Effect.Effect<string, E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> => {
  if (key === null && isRequired !== true) {
    return Effect.interruptible(work);
  }

  const owner = allowed === "anyone" || user === null ? NO_OWNER : user.userId;
  const tenant = allowed === "anyone" || allowed === "signed-in" ? null : membership?.tenantId;

  if (key === null || !isUsable(key, owner)) {
    return Effect.fail(new Refused("idempotency-key-required"));
  }

  return Effect.flatMap(
    Effect.promise(() => sha256Hex(JSON.stringify([name, tenant, input]))),
    (fingerprint) => withClaim({ owner, key, fingerprint }, work),
  );
};
