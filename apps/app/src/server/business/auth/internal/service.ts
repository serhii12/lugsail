import { Clock, Effect, Layer, Option } from "effect";

import { randomToken, sha256Hex } from "../../../foundation/crypto.ts";
import {
  Auth,
  type AuthContract,
  type Browser,
  LoginExpired,
  type Principal,
  SESSION_POLICY,
  type SessionRecord,
  SessionStore,
  type SessionStoreContract,
} from "../auth.ts";

const hashOf = (token: string) => Effect.promise(() => sha256Hex(token));

const hashesOf = Effect.fnUntraced(function* ({ sessionToken, ids }: Browser) {
  return {
    sessionHash: sessionToken === undefined ? null : yield* hashOf(sessionToken),
    idHashes: yield* Effect.forEach(ids, hashOf),
  };
});

const isExpired = (session: SessionRecord, now: number): boolean =>
  now - session.lastSeenAt >= SESSION_POLICY.idleTimeout ||
  now - session.createdAt >= SESSION_POLICY.absoluteTimeout;

const logins = (
  store: SessionStoreContract,
): Pick<AuthContract, "beginLogin" | "completeLogin" | "purgeAttempts"> => ({
  beginLogin: Effect.fn("auth.beginLogin")(function* (returnTo) {
    const now = yield* Clock.currentTimeMillis;

    const attempt = {
      state: randomToken(),
      nonce: randomToken(),
      codeVerifier: randomToken(),
      returnTo,
      expiresAt: now + SESSION_POLICY.attemptTtl,
    };

    yield* store.saveAttempt(attempt, now);

    return attempt;
  }),

  completeLogin: Effect.fn("auth.completeLogin")(function* (state) {
    const now = yield* Clock.currentTimeMillis;
    const attempt = yield* store.takeAttempt(state);

    if (Option.isNone(attempt) || attempt.value.expiresAt <= now) {
      return yield* new LoginExpired();
    }

    return attempt.value;
  }),

  purgeAttempts: Effect.flatMap(Clock.currentTimeMillis, store.purgeAttempts),
});

const sessions = (
  store: SessionStoreContract,
): Omit<AuthContract, "beginLogin" | "completeLogin" | "purgeAttempts"> => ({
  startSession: Effect.fn("auth.startSession")(function* (principal, browser) {
    const now = yield* Clock.currentTimeMillis;
    const token = randomToken();

    const session = {
      idHash: yield* hashOf(token),
      userId: principal.userId,
      createdAt: now,
      lastSeenAt: now,
    };

    yield* store.insert(session, yield* hashesOf(browser));

    return token;
  }),

  resolveSession: Effect.fn("auth.resolveSession")(function* (token) {
    const now = yield* Clock.currentTimeMillis;
    const idHash = yield* hashOf(token);
    const found = yield* store.find(idHash);

    if (Option.isNone(found)) {
      return Option.none<Principal>();
    }

    if (isExpired(found.value, now)) {
      yield* store.removeUnused(idHash, found.value.lastSeenAt);

      return Option.none<Principal>();
    }

    if (now - found.value.lastSeenAt >= SESSION_POLICY.touchInterval) {
      yield* store.touch(idHash, now);
    }

    return Option.some<Principal>({ userId: found.value.userId });
  }),

  endSessions: Effect.fn("auth.endSessions")(function* (browser) {
    yield* store.removeAll(yield* hashesOf(browser));
  }),

  endAllSessionsOf: Effect.fn("auth.endAllSessionsOf")(store.removeAllOf),

  purgeSessions: Effect.flatMap(Clock.currentTimeMillis, (now) =>
    store.purgeSessions(now - SESSION_POLICY.idleTimeout, now - SESSION_POLICY.absoluteTimeout),
  ),
});

export const authLayer: Layer.Layer<Auth, never, SessionStore> = Layer.effect(Auth)(
  SessionStore.use((store) => Effect.succeed({ ...logins(store), ...sessions(store) })),
);
