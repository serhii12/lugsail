// business: session lifecycle. OWASP session rules: random IDs with 256 bits, only a hash
// stored, an idle timeout and an absolute timeout, and a one-time login state.
import { Clock, Effect, Option } from "effect";

import { randomToken, sha256Hex } from "../../foundation/crypto.ts";
import { LoginExpired } from "./errors.ts";
import type { Principal } from "./principal.ts";
import { type LoginAttempt, SessionStore } from "./session-store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const SESSION_POLICY = {
  // A login must finish within this time.
  attemptTtl: 10 * MINUTE,
  // A session ends after this long without a request.
  idleTimeout: 8 * HOUR,
  // A session ends this long after login, used or not.
  absoluteTimeout: 7 * 24 * HOUR,
  // At most one "last seen" write per session in this window.
  touchInterval: 10 * MINUTE,
} as const;

const hashOf = (token: string) => Effect.promise(() => sha256Hex(token));

export const beginLogin = Effect.fn("auth.beginLogin")(function* (returnTo: string) {
  const store = yield* SessionStore;
  const now = yield* Clock.currentTimeMillis;

  const attempt: LoginAttempt = {
    state: randomToken(),
    nonce: randomToken(),
    codeVerifier: randomToken(),
    returnTo,
    expiresAt: now + SESSION_POLICY.attemptTtl,
  };

  yield* store.saveAttempt(attempt, now);

  return attempt;
});

// One use only: the attempt is removed before it is checked.
export const completeLogin = Effect.fn("auth.completeLogin")(function* (state: string) {
  const store = yield* SessionStore;
  const now = yield* Clock.currentTimeMillis;
  const attempt = yield* store.takeAttempt(state);

  if (Option.isNone(attempt) || attempt.value.expiresAt <= now) {
    return yield* new LoginExpired();
  }

  return attempt.value;
});

// Returns the token for the cookie. The store only ever sees its hash. Ends the session that
// this browser had before, if its token is given.
export const startSession = Effect.fn("auth.startSession")(function* (
  principal: Principal,
  previousToken?: string,
) {
  const store = yield* SessionStore;
  const now = yield* Clock.currentTimeMillis;
  const token = randomToken();

  const session = {
    idHash: yield* hashOf(token),
    userId: principal.userId,
    createdAt: now,
    lastSeenAt: now,
  };

  yield* store.insert(session, previousToken === undefined ? null : yield* hashOf(previousToken));

  return token;
});

export const resolveSession = Effect.fn("auth.resolveSession")(function* (token: string) {
  const store = yield* SessionStore;
  const now = yield* Clock.currentTimeMillis;
  const idHash = yield* hashOf(token);
  const found = yield* store.find(idHash);

  if (Option.isNone(found)) {
    return Option.none<Principal>();
  }

  const session = found.value;

  const expired =
    now - session.lastSeenAt >= SESSION_POLICY.idleTimeout ||
    now - session.createdAt >= SESSION_POLICY.absoluteTimeout;

  if (expired) {
    yield* store.remove(idHash);

    return Option.none<Principal>();
  }

  if (now - session.lastSeenAt >= SESSION_POLICY.touchInterval) {
    yield* store.touch(idHash, now);
  }

  return Option.some<Principal>({ userId: session.userId });
});

export const endSession = Effect.fn("auth.endSession")(function* (token: string) {
  const store = yield* SessionStore;

  yield* store.remove(yield* hashOf(token));
});
