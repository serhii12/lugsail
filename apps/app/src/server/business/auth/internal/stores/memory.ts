import { Effect, Layer, Option } from "effect";

import {
  type BrowserHashes,
  IdentityStore,
  type LoginAttempt,
  type SessionRecord,
  SessionStore,
  type SessionStoreContract,
  type UserId,
} from "../../auth.ts";

type AboutAttempts = "saveAttempt" | "takeAttempt" | "purgeAttempts" | "removeAttempts";

const loginAttempts = (): Pick<SessionStoreContract, AboutAttempts> => {
  const attempts = new Map<string, LoginAttempt>();

  return {
    saveAttempt: (attempt, now) =>
      Effect.sync(() => {
        for (const [state, saved] of attempts) {
          if (saved.expiresAt < now) {
            attempts.delete(state);
          }
        }

        if (attempts.has(attempt.state)) {
          throw new Error("This state is already saved");
        }

        attempts.set(attempt.state, attempt);
      }),

    takeAttempt: (state) =>
      Effect.sync(() => {
        const attempt = Option.fromNullishOr(attempts.get(state));

        attempts.delete(state);

        return attempt;
      }),

    purgeAttempts: (expiredBefore) =>
      Effect.sync(() => {
        for (const [state, { expiresAt }] of attempts) {
          if (expiresAt < expiredBefore) {
            attempts.delete(state);
          }
        }
      }),

    removeAttempts: Effect.sync(() => {
      const { size } = attempts;

      attempts.clear();

      return size;
    }),
  };
};

const browserSessions = (): Omit<SessionStoreContract, AboutAttempts> => {
  const sessions = new Map<string, SessionRecord>();
  const sessionOf = new Map<string, string>();

  const removeAll = ({ sessionHash, idHashes }: BrowserHashes): void => {
    sessions.delete(sessionHash ?? "");

    for (const hash of idHashes) {
      sessions.delete(sessionOf.get(hash) ?? "");
      sessionOf.delete(hash);
    }
  };

  return {
    insert: (session, browser) =>
      Effect.sync(() => {
        removeAll(browser);
        sessions.set(session.idHash, session);

        for (const hash of browser.idHashes.slice(0, 1)) {
          sessionOf.set(hash, session.idHash);
        }
      }),

    find: (idHash) => Effect.sync(() => Option.fromNullishOr(sessions.get(idHash))),

    touch: (idHash, lastSeenAt) =>
      Effect.sync(() => {
        const session = sessions.get(idHash);

        if (session !== undefined && session.lastSeenAt < lastSeenAt) {
          sessions.set(idHash, { ...session, lastSeenAt });
        }
      }),

    removeAll: (browser) => Effect.sync(() => removeAll(browser)),

    removeAllOf: (userId) =>
      Effect.sync(() => {
        for (const [idHash, session] of sessions) {
          if (session.userId === userId) {
            sessions.delete(idHash);
          }
        }
      }),

    removeUnused: (idHash, lastSeenAt) =>
      Effect.sync(() => {
        const session = sessions.get(idHash);

        if (session !== undefined && session.lastSeenAt <= lastSeenAt) {
          sessions.delete(idHash);
        }
      }),

    purgeSessions: (usedUntil, madeUntil) =>
      Effect.sync(() => {
        for (const [idHash, { lastSeenAt, createdAt }] of sessions) {
          if (lastSeenAt <= usedUntil || createdAt <= madeUntil) {
            sessions.delete(idHash);
          }
        }
      }),

    removeSome: (atMost) =>
      Effect.sync(
        () =>
          [...sessions.keys()].slice(0, atMost).filter((idHash) => sessions.delete(idHash)).length,
      ),
  };
};

export const memorySessionStore = (): Layer.Layer<SessionStore> =>
  Layer.succeed(SessionStore)({ ...loginAttempts(), ...browserSessions() });

export const memoryIdentityStore = (): Layer.Layer<IdentityStore> => {
  const users = new Map<string, UserId>();

  return Layer.succeed(IdentityStore)({
    find: ({ issuer, subject }) =>
      Effect.sync(() => Option.fromNullishOr(users.get(JSON.stringify([issuer, subject])))),

    make: ({ issuer, subject }, candidate) =>
      Effect.sync(() => {
        const key = JSON.stringify([issuer, subject]);
        const known = users.get(key);

        if (known !== undefined) {
          return known;
        }

        if ([...users.values()].includes(candidate)) {
          throw new Error("This user has a first identity already");
        }

        users.set(key, candidate);

        return candidate;
      }),
  });
};
