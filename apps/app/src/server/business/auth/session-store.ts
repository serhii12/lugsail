// business: browser sessions and in-flight logins. The contract only. D1 and in-memory
// stores implement it under ./stores. Times are Unix milliseconds.
import { Context, type Effect, type Option, Schema } from "effect";

import { UserId } from "./principal.ts";

export const SessionRecord = Schema.Struct({
  idHash: Schema.String,
  userId: UserId,
  createdAt: Schema.Finite,
  lastSeenAt: Schema.Finite,
});

export type SessionRecord = typeof SessionRecord.Type;

// What the callback needs to finish a login: the CSRF state, the ID token nonce, the PKCE
// verifier, and the same-origin path to return to.
export const LoginAttempt = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  codeVerifier: Schema.String,
  returnTo: Schema.String,
  expiresAt: Schema.Finite,
});

export type LoginAttempt = typeof LoginAttempt.Type;

export interface SessionStoreContract {
  // Also removes the attempts that expired before `now`.
  readonly saveAttempt: (attempt: LoginAttempt, now: number) => Effect.Effect<void>;
  // Removes the attempt and returns it. A second call with the same state finds nothing.
  readonly takeAttempt: (state: string) => Effect.Effect<Option.Option<LoginAttempt>>;
  // Removes the session it replaces in the same step.
  readonly insert: (session: SessionRecord, replacesIdHash: string | null) => Effect.Effect<void>;
  readonly find: (idHash: string) => Effect.Effect<Option.Option<SessionRecord>>;
  readonly touch: (idHash: string, lastSeenAt: number) => Effect.Effect<void>;
  readonly remove: (idHash: string) => Effect.Effect<void>;
}

export class SessionStore extends Context.Service<SessionStore, SessionStoreContract>()(
  "SessionStore",
) {}
