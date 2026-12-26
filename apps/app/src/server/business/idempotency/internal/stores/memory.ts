// business/storage: in-memory IdempotencyStore for tests. Same contract as D1.
import { Effect, Layer } from "effect";

import { randomToken } from "../../../../foundation/crypto.ts";
import {
  type Claim,
  CLAIM_LAPSE_MS,
  IDEMPOTENCY_TTL_MS,
  IdempotencyStore,
  type SavedResponse,
} from "../../idempotency.ts";

interface SavedKey {
  readonly fingerprint: string;
  readonly claimId: string;
  readonly claimedAt: number;
  readonly response: SavedResponse | null;
}

// Null when the claim got no answer in time, so this request may take it over.
const toClaim = (saved: SavedKey, fingerprint: string, now: number): Claim | null => {
  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  if (saved.response !== null) {
    return { state: "replay", response: saved.response };
  }

  return now - saved.claimedAt >= CLAIM_LAPSE_MS ? null : { state: "in-progress" };
};

const id = (userId: string, key: string): string => `${userId}\u0000${key}`;

export const memoryIdempotencyStore = (): Layer.Layer<IdempotencyStore> => {
  const keys = new Map<string, SavedKey>();

  // The key, if this claim still holds it and has no answer yet.
  const held = (entry: string, claimId: string): SavedKey | undefined => {
    const saved = keys.get(entry);

    return saved?.claimId === claimId && saved.response === null ? saved : undefined;
  };

  return Layer.succeed(IdempotencyStore)({
    claim: (userId, key, fingerprint, now) =>
      Effect.sync(() => {
        for (const [entry, saved] of keys) {
          if (saved.claimedAt < now - IDEMPOTENCY_TTL_MS) {
            keys.delete(entry);
          }
        }

        const saved = keys.get(id(userId, key));
        const existing = saved === undefined ? null : toClaim(saved, fingerprint, now);

        if (existing !== null) {
          return existing;
        }

        const claimId = randomToken();

        keys.set(id(userId, key), { fingerprint, claimId, claimedAt: now, response: null });

        return { state: "claimed", claimId };
      }),

    complete: (userId, key, claimId, response) =>
      Effect.sync(() => {
        const saved = held(id(userId, key), claimId);

        if (saved !== undefined) {
          keys.set(id(userId, key), { ...saved, response });
        }
      }),

    release: (userId, key, claimId) =>
      Effect.sync(() => {
        if (held(id(userId, key), claimId) !== undefined) {
          keys.delete(id(userId, key));
        }
      }),
  });
};
