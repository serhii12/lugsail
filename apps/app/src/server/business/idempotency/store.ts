// business: idempotency keys. The contract only. D1 and in-memory stores implement it.
//
// A client sends the same Idempotency-Key when it retries a request. The first request
// claims the key. A retry with the same request gets the saved response. A retry while the
// first request still runs gets a conflict. The same key with a different request is refused.
//
// A request can die before it answers. Its claim then lapses, and a retry takes the key over.
// Each claim has its own ID, so the first request changes nothing if it finishes after that.
import { Context, type Effect } from "effect";

import type { UserId } from "../auth/principal.ts";

// A saved response is kept for 24 hours. A retry after that runs the request again.
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

// A claim with no answer lapses after 30 seconds.
export const CLAIM_LAPSE_MS = 30 * 1_000;

// What a retry gets back. Only a success (2xx) is saved. The headers are the ones a client
// needs to go on: what the body is, where the new object is, and its version.
export interface SavedResponse {
  readonly status: number;
  readonly body: string;
  readonly contentType: string | null;
  readonly location: string | null;
  readonly etag: string | null;
}

export type Claim =
  | { readonly state: "claimed"; readonly claimId: string }
  | { readonly state: "replay"; readonly response: SavedResponse }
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
  // Saves the response that a retry will get. Does nothing if another request took over.
  readonly complete: (
    userId: UserId,
    key: string,
    claimId: string,
    response: SavedResponse,
  ) => Effect.Effect<void>;
  // Frees the key after any other answer, so a retry runs the request again.
  // Does nothing if another request took over.
  readonly release: (userId: UserId, key: string, claimId: string) => Effect.Effect<void>;
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyContract>()(
  "IdempotencyStore",
) {}
