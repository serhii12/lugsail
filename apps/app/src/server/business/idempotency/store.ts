// business: idempotency keys. The contract only. D1 and in-memory stores implement it.
//
// A client sends the same Idempotency-Key when it retries a request. The first request
// claims the key. A retry with the same request gets the saved response. A retry while the
// first request still runs gets a conflict. The same key with a different request is refused.
import { Context, type Effect } from "effect";

import type { UserId } from "../auth/principal.ts";

// A saved response is kept for 24 hours. A retry after that runs the request again.
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

export type Claim =
  | { readonly state: "claimed" }
  | { readonly state: "replay"; readonly status: number; readonly body: string }
  | { readonly state: "in-progress" }
  | { readonly state: "mismatch" };

export interface IdempotencyContract {
  // Claims the key for this user. Removes keys older than the TTL in the same step.
  // Two requests at once never both get "claimed".
  readonly claim: (
    userId: UserId,
    key: string,
    fingerprint: string,
    now: number,
  ) => Effect.Effect<Claim>;
  // Saves the response that a retry will get.
  readonly complete: (
    userId: UserId,
    key: string,
    status: number,
    body: string,
  ) => Effect.Effect<void>;
  // Frees the key after a failure, so the client can retry.
  readonly release: (userId: UserId, key: string) => Effect.Effect<void>;
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyContract>()(
  "IdempotencyStore",
) {}
