import { Effect, Layer, Option } from "effect";

import {
  type BrowserHashes,
  type LoginAttempt,
  type SessionRecord,
  SessionStore,
} from "../../auth.ts";

export const memorySessionStore = (): Layer.Layer<SessionStore> => {
  const attempts = new Map<string, LoginAttempt>();
  const sessions = new Map<string, SessionRecord>();
  const sessionOf = new Map<string, string>();

  const removeAll = ({ sessionHash, idHashes }: BrowserHashes): void => {
    sessions.delete(sessionHash ?? "");

    for (const hash of idHashes) {
      sessions.delete(sessionOf.get(hash) ?? "");
      sessionOf.delete(hash);
    }
  };

  return Layer.succeed(SessionStore)({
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

    removeUnused: (idHash, lastSeenAt) =>
      Effect.sync(() => {
        const session = sessions.get(idHash);

        if (session !== undefined && session.lastSeenAt <= lastSeenAt) {
          sessions.delete(idHash);
        }
      }),
  });
};
