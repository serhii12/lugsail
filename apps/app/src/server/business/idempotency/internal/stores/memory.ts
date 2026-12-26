import { Effect, Layer } from "effect";

import { randomToken } from "../../../../foundation/crypto.ts";
import {
  type Claim,
  CLAIM_LAPSE_MS,
  IDEMPOTENCY_TTL_MS,
  IdempotencyStore,
} from "../../idempotency.ts";

interface SavedKey {
  readonly fingerprint: string;
  readonly claimId: string;
  readonly claimedAt: number;
  readonly answer: string | null;
}

// Null when the claim got no answer in time, so this request may take it over.
const toClaim = (saved: SavedKey, fingerprint: string, now: number): Claim | null => {
  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  if (saved.answer !== null) {
    return { state: "replay", answer: saved.answer };
  }

  const lapsesAt = saved.claimedAt + CLAIM_LAPSE_MS;

  return now >= lapsesAt ? null : { state: "in-progress", lapsesAt };
};

const id = (userId: string, key: string): string => `${userId}\u0000${key}`;

export const memoryIdempotencyStore = (): Layer.Layer<IdempotencyStore> => {
  const keys = new Map<string, SavedKey>();

  const dropExpired = (now: number): void => {
    for (const [entry, saved] of keys) {
      if (saved.claimedAt < now - IDEMPOTENCY_TTL_MS) {
        keys.delete(entry);
      }
    }
  };

  // The key, if this claim still holds it and has no answer yet.
  const held = (entry: string, claimId: string): SavedKey | undefined => {
    const saved = keys.get(entry);

    return saved?.claimId === claimId && saved.answer === null ? saved : undefined;
  };

  return Layer.succeed(IdempotencyStore)({
    claim: (userId, key, fingerprint, now) =>
      Effect.sync(() => {
        dropExpired(now);

        const saved = keys.get(id(userId, key));
        const existing = saved === undefined ? null : toClaim(saved, fingerprint, now);

        if (existing !== null) {
          return existing;
        }

        const claimId = randomToken();

        keys.set(id(userId, key), { fingerprint, claimId, claimedAt: now, answer: null });

        return { state: "claimed", claimId };
      }),

    complete: (userId, key, claimId, answer) =>
      Effect.sync(() => {
        const saved = held(id(userId, key), claimId);

        if (saved !== undefined) {
          keys.set(id(userId, key), { ...saved, answer });
        }
      }),

    release: (userId, key, claimId) =>
      Effect.sync(() => {
        if (held(id(userId, key), claimId) !== undefined) {
          keys.delete(id(userId, key));
        }
      }),

    purge: (now) => Effect.sync(() => dropExpired(now)),
  });
};
