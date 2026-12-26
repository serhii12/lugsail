import { Effect, Layer, Option } from "effect";

import { type LoginAttempt, type SessionRecord, SessionStore } from "../../auth.ts";

export const memorySessionStore = (): Layer.Layer<SessionStore> => {
  const attempts = new Map<string, LoginAttempt>();
  const sessions = new Map<string, SessionRecord>();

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

    insert: (session, replacesIdHash) =>
      Effect.sync(() => {
        sessions.delete(replacesIdHash ?? "");
        sessions.set(session.idHash, session);
      }),

    find: (idHash) => Effect.sync(() => Option.fromNullishOr(sessions.get(idHash))),

    touch: (idHash, lastSeenAt) =>
      Effect.sync(() => {
        const session = sessions.get(idHash);

        if (session !== undefined) {
          sessions.set(idHash, { ...session, lastSeenAt });
        }
      }),

    remove: (idHash) => Effect.sync(() => void sessions.delete(idHash)),

    purgeAttempts: (expiredBefore) =>
      Effect.sync(() => {
        for (const [state, { expiresAt }] of attempts) {
          if (expiresAt < expiredBefore) {
            attempts.delete(state);
          }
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
  });
};
