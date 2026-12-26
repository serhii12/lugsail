// Lets a client retry a request, and gives it the saved answer of the first run.
import { Context, type Effect } from "effect";

import type { UserId } from "../auth/auth.ts";

// A saved response is kept for 24 hours. A retry after that runs the request again.
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

// A claim with no answer lapses after 30 seconds, and a retry may then run the request again.
export const CLAIM_LAPSE_MS = 30 * 1_000;

// What a retry gets back. Only a success is saved. The gate of the actions fills in `body` alone,
// with the JSON of the answer, and each door makes its own response from it.
export interface SavedResponse {
  readonly status: number;
  readonly body: string;
  readonly contentType: string | null;
  readonly location: string | null;
  readonly etag: string | null;
}

// A call with no account has no owner. The empty text can never be a user ID, which has at least one
// character.
export const NO_OWNER = "";

export type KeyOwner = UserId | typeof NO_OWNER;

export type Claim =
  | { readonly state: "claimed"; readonly claimId: string }
  | { readonly state: "replay"; readonly response: SavedResponse }
  | { readonly state: "in-progress" }
  | { readonly state: "mismatch" };

// A saved answer is given again for as long as it is kept, and nothing runs. Of two requests at
// once, one runs. A run may repeat in two cases: it failed or took too long, or it outlived its claim. So a change
// that must never happen twice also needs a guard of its own, such as a unique key.
export interface IdempotencyContract {
  // Claims the key for this owner. Removes keys older than the TTL in the same step.
  // Of two requests at once, only one gets "claimed".
  readonly claim: (
    owner: KeyOwner,
    key: string,
    fingerprint: string,
    now: number,
  ) => Effect.Effect<Claim>;
  // Saves the response that every later retry will get. Does nothing if another request took over.
  readonly complete: (
    owner: KeyOwner,
    key: string,
    claimId: string,
    response: SavedResponse,
  ) => Effect.Effect<void>;
  // Frees the key after any other answer, so a retry runs the request again.
  // Does nothing if another request took over.
  readonly release: (owner: KeyOwner, key: string, claimId: string) => Effect.Effect<void>;
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyContract>()(
  "IdempotencyStore",
) {}
