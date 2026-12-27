// Lets a client retry a request, and gives it the saved answer of the first run.
import { Context, type Effect } from "effect";

import type { UserId } from "../../foundation/ids.ts";

// A saved answer is kept for 24 hours. A retry after that runs the request again.
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

// A claim with no answer lapses after 30 seconds, and a retry may then run the request again.
export const CLAIM_LAPSE_MS = 30 * 1_000;

// A call with no account has no owner. The empty text can never be a user ID, which has at least one
// character.
export const NO_OWNER = "";

export type KeyOwner = UserId | typeof NO_OWNER;

export type Claim =
  | { readonly state: "claimed"; readonly claimId: string }
  | { readonly state: "replay"; readonly answer: string }
  // `lapsesAt` is in Unix milliseconds.
  | { readonly state: "in-progress"; readonly lapsesAt: number }
  | { readonly state: "mismatch" };

// A saved answer is given again for as long as it is kept, and nothing runs. Of two requests at
// once, one runs. A run may repeat after its claim lapsed or its key expired. So the store of a `once`
// action also saves the key, under a unique index.
export interface IdempotencyContract {
  // Claims the key for this owner. Removes keys older than the TTL in the same step.
  // Of two requests at once, only one gets "claimed".
  readonly claim: (
    owner: KeyOwner,
    key: string,
    fingerprint: string,
    now: number,
  ) => Effect.Effect<Claim>;
  // Saves the JSON answer that every later retry will get. Does nothing if another request took over.
  readonly complete: (
    owner: KeyOwner,
    key: string,
    claimId: string,
    answer: string,
  ) => Effect.Effect<void>;
  // Frees the key of a run that wrote nothing, so a retry runs the request again.
  // Does nothing if another request took over.
  readonly release: (owner: KeyOwner, key: string, claimId: string) => Effect.Effect<void>;
  // Removes keys older than the TTL, for an app that nobody writes to.
  readonly purge: (now: number) => Effect.Effect<void>;
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyContract>()(
  "IdempotencyStore",
) {}
