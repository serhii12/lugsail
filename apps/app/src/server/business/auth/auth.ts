// Signs people in and out, and says who is calling.

import { Context, type Effect, type Option, Schema } from "effect";

import { UserId } from "../../foundation/ids.ts";
import { action, noInput } from "../action/action.ts";

export { UserId };

// No role, because a role belongs to a membership in a tenant.
export const Principal = Schema.Struct({
  userId: UserId,
});

export type Principal = typeof Principal.Type;

// Only this pair names a person, never an email.
export const Identity = Schema.Struct({
  // As settings.ts writes it, and never as a token does.
  issuer: Schema.String,
  // The `sub` claim as sent, compared exactly.
  subject: Schema.String.check(Schema.isPattern(/^[\x20-\x7E]{1,255}$/u)),
});

export type Identity = typeof Identity.Type;

export class LoginExpired extends Schema.TaggedError<LoginExpired>()("LoginExpired", {}) {}

// Times are Unix milliseconds.
export const LoginAttempt = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  codeVerifier: Schema.String,
  returnTo: Schema.String,
  expiresAt: Schema.Finite,
});

export type LoginAttempt = typeof LoginAttempt.Type;

// Only the hash of its token is ever stored.
export const SessionRecord = Schema.Struct({
  idHash: Schema.String,
  userId: UserId,
  createdAt: Schema.Finite,
  lastSeenAt: Schema.Finite,
});

export type SessionRecord = typeof SessionRecord.Type;

// A release before our own user IDs saved the ID of a provider.
export const SavedSession = Schema.Struct({ ...SessionRecord.fields, userId: Schema.String });

export type SavedSession = typeof SavedSession.Type;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const SESSION_POLICY = {
  attemptTtl: 10 * MINUTE,
  idleTimeout: 8 * HOUR,
  // Counts from the sign-in, used or not.
  absoluteTimeout: 7 * 24 * HOUR,
  // Counts from the last sign-in, and must be longer than any session.
  browserLifetime: 8 * 24 * HOUR,
  // A session records its last use at most once in this time.
  touchInterval: 10 * MINUTE,
} as const;

// After two first sign-ins at once a browser has two IDs, oldest first.
export interface Browser {
  readonly sessionToken: string | undefined;
  readonly ids: ReadonlyArray<string>;
}

export const actions = {
  signOutEverywhere: action({
    name: "sign_out_everywhere",
    does: "End every browser session of the caller, this one too, while access tokens stay valid until they expire.",
    allowed: "signed-in",
    input: noInput,
    output: Schema.Null,
    refuses: [],
  }),
};

export interface AuthContract {
  // With `mayMake` it makes one at the first call, and two first calls at once give one user. None
  // only when nobody tied the identity to a user and `mayMake` is false.
  readonly userOf: (identity: Identity, mayMake: boolean) => Effect.Effect<Option.Option<UserId>>;
  readonly beginLogin: (returnTo: string) => Effect.Effect<LoginAttempt>;
  // Works once for each attempt.
  readonly completeLogin: (state: string) => Effect.Effect<LoginAttempt, LoginExpired>;
  // Returns the token for the cookie. Ends every other session of this browser, also one that starts
  // at the same moment.
  readonly startSession: (principal: Principal, browser: Browser) => Effect.Effect<string>;
  // Keeps the session alive. Ends one whose user ID is not one of ours.
  readonly resolveSession: (token: string) => Effect.Effect<Option.Option<Principal>>;
  // Also one whose cookie the browser lost.
  readonly endSessions: (browser: Browser) => Effect.Effect<void>;
  readonly endAllSessionsOf: (userId: UserId) => Effect.Effect<void>;
  readonly purgeSessions: Effect.Effect<void>;
  readonly purgeAttempts: Effect.Effect<void>;
}

export class Auth extends Context.Service<Auth, AuthContract>()("Auth") {}

// Each method is one atomic step. No method changes or removes a row.
export interface IdentityStoreContract {
  readonly find: (identity: Identity) => Effect.Effect<Option.Option<UserId>>;
  // Returns the user that the identity has now, which is `candidate` only when none was there.
  readonly make: (identity: Identity, candidate: UserId) => Effect.Effect<UserId>;
}

export class IdentityStore extends Context.Service<IdentityStore, IdentityStoreContract>()(
  "IdentityStore",
) {}

export interface BrowserHashes {
  readonly sessionHash: string | null;
  readonly idHashes: ReadonlyArray<string>;
}

// Each method is one atomic step.
export interface SessionStoreContract {
  // Also removes the attempts that expired before `now`.
  readonly saveAttempt: (attempt: LoginAttempt, now: number) => Effect.Effect<void>;
  // A second call finds nothing.
  readonly takeAttempt: (state: string) => Effect.Effect<Option.Option<LoginAttempt>>;
  // Also removes the other sessions of this browser. Keeps the new one under the first ID, and one ID
  // never has two sessions.
  readonly insert: (session: SessionRecord, browser: BrowserHashes) => Effect.Effect<void>;
  // As it was saved, so its user ID may be one of a provider.
  readonly find: (idHash: string) => Effect.Effect<Option.Option<SavedSession>>;
  // An earlier time than the saved one changes nothing.
  readonly touch: (idHash: string, lastSeenAt: number) => Effect.Effect<void>;
  readonly removeAll: (browser: BrowserHashes) => Effect.Effect<void>;
  readonly removeAllOf: (userId: UserId) => Effect.Effect<void>;
  // Only if nobody used it after `lastSeenAt`.
  readonly removeUnused: (idHash: string, lastSeenAt: number) => Effect.Effect<void>;
  readonly purgeSessions: (usedUntil: number, madeUntil: number) => Effect.Effect<void>;
  readonly purgeAttempts: (expiredBefore: number) => Effect.Effect<void>;
  // Of anyone. Returns how many: fewer than `atMost` only when none was left.
  readonly removeSome: (atMost: number) => Effect.Effect<number>;
  // Of anyone. Returns how many.
  readonly removeAttempts: Effect.Effect<number>;
}

export class SessionStore extends Context.Service<SessionStore, SessionStoreContract>()(
  "SessionStore",
) {}
