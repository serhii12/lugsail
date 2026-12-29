// Lets a client retry a request, and gives it the saved answer of the first run.

import { Context, type Effect } from "effect";

import type { UserId } from "../../foundation/ids.ts";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

// A claim with no answer lapses then, and a retry may run the request again.
export const CLAIM_LAPSE_MS = 30 * 1_000;

// A call with no account has no owner. The empty text can never be a user ID.
export const NO_OWNER = "";

export type KeyOwner = UserId | typeof NO_OWNER;

export type Claim =
  | { readonly state: "claimed"; readonly claimId: string }
  | { readonly state: "replay"; readonly answer: string }
  // In Unix milliseconds.
  | { readonly state: "in-progress"; readonly lapsesAt: number }
  | { readonly state: "mismatch" };

// Of two requests at once, one runs. A run may repeat after its claim lapsed or its key expired, so
// the store of a `once` action also saves the key, under a unique index.
export interface IdempotencyContract {
  // Of two requests at once, only one gets "claimed". Removes keys older than the TTL in the same
  // step.
  readonly claim: (
    owner: KeyOwner,
    key: string,
    fingerprint: string,
    now: number,
  ) => Effect.Effect<Claim>;
  // Does nothing if another request took over.
  readonly complete: (
    owner: KeyOwner,
    key: string,
    claimId: string,
    answer: string,
  ) => Effect.Effect<void>;
  // Only for a run that wrote nothing. Does nothing if another request took over.
  readonly release: (owner: KeyOwner, key: string, claimId: string) => Effect.Effect<void>;
  // For an app that nobody writes to.
  readonly purge: (now: number) => Effect.Effect<void>;
}

export class IdempotencyStore extends Context.Service<IdempotencyStore, IdempotencyContract>()(
  "IdempotencyStore",
) {}
