// business/storage: in-memory SessionStore for tests. Same contract as D1.
import { Effect, Layer, Option } from "effect";

import { type LoginAttempt, type SessionRecord, SessionStore } from "../session-store.ts";

export const memorySessionStore = (): Layer.Layer<SessionStore> => {
  const attempts = new Map<string, LoginAttempt>();
  const sessions = new Map<string, SessionRecord>();

  return Layer.succeed(SessionStore)({
    saveAttempt: (attempt) => Effect.sync(() => void attempts.set(attempt.state, attempt)),

    takeAttempt: (state) =>
      Effect.sync(() => {
        const attempt = Option.fromNullishOr(attempts.get(state));

        attempts.delete(state);

        return attempt;
      }),

    insert: (session) => Effect.sync(() => void sessions.set(session.idHash, session)),

    find: (idHash) => Effect.sync(() => Option.fromNullishOr(sessions.get(idHash))),

    touch: (idHash, lastSeenAt) =>
      Effect.sync(() => {
        const session = sessions.get(idHash);

        if (session !== undefined) {
          sessions.set(idHash, { ...session, lastSeenAt });
        }
      }),

    remove: (idHash) => Effect.sync(() => void sessions.delete(idHash)),
  });
};
