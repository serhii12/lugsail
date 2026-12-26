// Signs people in and out, and says who is calling.
import { Context, type Effect, type Option, Schema } from "effect";

import { UserId } from "../../foundation/ids.ts";

export { UserId };

// A verified caller. It has no role, because a role belongs to a membership in a tenant.
export const Principal = Schema.Struct({
  userId: UserId,
});

export type Principal = typeof Principal.Type;

// The sign-in took too long, or its callback was already used.
export class LoginExpired extends Schema.TaggedError<LoginExpired>()("LoginExpired", {}) {}

// What the callback needs to finish a sign-in. Times are Unix milliseconds.
export const LoginAttempt = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  codeVerifier: Schema.String,
  returnTo: Schema.String,
  expiresAt: Schema.Finite,
});

export type LoginAttempt = typeof LoginAttempt.Type;

// A signed-in browser. Only the hash of its token is ever stored.
export const SessionRecord = Schema.Struct({
  idHash: Schema.String,
  userId: UserId,
  createdAt: Schema.Finite,
  lastSeenAt: Schema.Finite,
});

export type SessionRecord = typeof SessionRecord.Type;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const SESSION_POLICY = {
  // A sign-in must finish within this time.
  attemptTtl: 10 * MINUTE,
  // A session ends after this long without a request.
  idleTimeout: 8 * HOUR,
  // A session ends this long after sign-in, used or not.
  absoluteTimeout: 7 * 24 * HOUR,
  // A session records its last use at most once in this time.
  touchInterval: 10 * MINUTE,
} as const;

export interface AuthContract {
  readonly beginLogin: (returnTo: string) => Effect.Effect<LoginAttempt>;
  // Works once for each attempt.
  readonly completeLogin: (state: string) => Effect.Effect<LoginAttempt, LoginExpired>;
  // Returns the token for the cookie. Ends the session that this browser had before.
  readonly startSession: (
    principal: Principal,
    previousToken: string | undefined,
  ) => Effect.Effect<string>;
  // Finds who a token belongs to, and keeps that session alive.
  readonly resolveSession: (token: string) => Effect.Effect<Option.Option<Principal>>;
  readonly endSession: (token: string) => Effect.Effect<void>;
  // Removes the sessions that ended by themselves.
  readonly purgeSessions: Effect.Effect<void>;
  // Removes the sign-ins that nobody finished.
  readonly purgeAttempts: Effect.Effect<void>;
}

export class Auth extends Context.Service<Auth, AuthContract>()("Auth") {}

// Where sessions and unfinished sign-ins are kept. Each method is one atomic step.
export interface SessionStoreContract {
  // Also removes the attempts that expired before `now`.
  readonly saveAttempt: (attempt: LoginAttempt, now: number) => Effect.Effect<void>;
  // Removes the attempt and returns it, so a second call finds nothing.
  readonly takeAttempt: (state: string) => Effect.Effect<Option.Option<LoginAttempt>>;
  // Also removes the session that this one replaces.
  readonly insert: (session: SessionRecord, replacesIdHash: string | null) => Effect.Effect<void>;
  readonly find: (idHash: string) => Effect.Effect<Option.Option<SessionRecord>>;
  readonly touch: (idHash: string, lastSeenAt: number) => Effect.Effect<void>;
  readonly remove: (idHash: string) => Effect.Effect<void>;
  // Removes the sessions last used, or made, at these times or before.
  readonly purgeSessions: (usedUntil: number, madeUntil: number) => Effect.Effect<void>;
  readonly purgeAttempts: (expiredBefore: number) => Effect.Effect<void>;
}

export class SessionStore extends Context.Service<SessionStore, SessionStoreContract>()(
  "SessionStore",
) {}
