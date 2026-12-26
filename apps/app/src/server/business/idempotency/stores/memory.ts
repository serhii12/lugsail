// business/storage: in-memory IdempotencyStore for tests. Same contract as D1.
import { Effect, Layer } from "effect";

import { type Claim, IDEMPOTENCY_TTL_MS, IdempotencyStore } from "../store.ts";

interface SavedKey {
  readonly fingerprint: string;
  readonly createdAt: number;
  readonly response: { readonly status: number; readonly body: string } | null;
}

const toClaim = (saved: SavedKey, fingerprint: string): Claim => {
  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  return saved.response === null
    ? { state: "in-progress" }
    : { state: "replay", status: saved.response.status, body: saved.response.body };
};

const id = (userId: string, key: string): string => `${userId}\u0000${key}`;

export const memoryIdempotencyStore = (): Layer.Layer<IdempotencyStore> => {
  const keys = new Map<string, SavedKey>();

  return Layer.succeed(IdempotencyStore)({
    claim: (userId, key, fingerprint, now) =>
      Effect.sync(() => {
        for (const [entry, saved] of keys) {
          if (saved.createdAt < now - IDEMPOTENCY_TTL_MS) {
            keys.delete(entry);
          }
        }

        const saved = keys.get(id(userId, key));

        if (saved !== undefined) {
          return toClaim(saved, fingerprint);
        }

        keys.set(id(userId, key), { fingerprint, createdAt: now, response: null });

        return { state: "claimed" };
      }),

    complete: (userId, key, status, body) =>
      Effect.sync(() => {
        const saved = keys.get(id(userId, key));

        if (saved !== undefined) {
          keys.set(id(userId, key), { ...saved, response: { status, body } });
        }
      }),

    release: (userId, key) =>
      Effect.sync(() => {
        keys.delete(id(userId, key));
      }),
  });
};
