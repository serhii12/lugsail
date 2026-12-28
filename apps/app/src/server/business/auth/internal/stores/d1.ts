// business/storage: SessionStore on Cloudflare D1. Parameterized SQL only.
import { Effect, Layer, Option, Schema } from "effect";

import type { D1OneByOne } from "../../../../foundation/d1.ts";
import {
  type BrowserHashes,
  type Identity,
  IdentityStore,
  LoginAttempt,
  SavedSession,
  SessionStore,
  type SessionStoreContract,
  UserId,
} from "../../auth.ts";

const decodeAttempt = Schema.decodeUnknownEffect(LoginAttempt);
const decodeSession = Schema.decodeUnknownEffect(SavedSession);

const SESSION_COLUMNS =
  "id_hash AS idHash, user_id AS userId, created_at AS createdAt, last_seen_at AS lastSeenAt";

const ATTEMPT_COLUMNS =
  "state, nonce, code_verifier AS codeVerifier, return_to AS returnTo, expires_at AS expiresAt";

// In-flight logins (OIDC state, nonce and PKCE verifier).
const loginAttempts = (
  db: D1Database,
): Pick<SessionStoreContract, "saveAttempt" | "takeAttempt" | "purgeAttempts"> => ({
  // Expired attempts are removed in the same batch, so the table stays small.
  saveAttempt: (attempt, now) =>
    Effect.promise(() =>
      db.batch([
        db.prepare("DELETE FROM login_attempts WHERE expires_at < ?1").bind(now),
        db
          .prepare(
            `INSERT INTO login_attempts (state, nonce, code_verifier, return_to, expires_at)
               VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(
            attempt.state,
            attempt.nonce,
            attempt.codeVerifier,
            attempt.returnTo,
            attempt.expiresAt,
          ),
      ]),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.login_attempts.save")),

  // DELETE ... RETURNING is one statement, so two callbacks cannot both take it.
  takeAttempt: (state) =>
    Effect.promise(() =>
      db
        .prepare(`DELETE FROM login_attempts WHERE state = ?1 RETURNING ${ATTEMPT_COLUMNS}`)
        .bind(state)
        .first(),
    ).pipe(
      Effect.flatMap((row) =>
        row === null ? Effect.succeed(Option.none()) : Effect.map(decodeAttempt(row), Option.some),
      ),
      Effect.orDie,
      Effect.withSpan("d1.login_attempts.take"),
    ),

  purgeAttempts: (expiredBefore) =>
    Effect.promise(() =>
      db.prepare("DELETE FROM login_attempts WHERE expires_at < ?1").bind(expiredBefore).run(),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.login_attempts.purge")),
});

const removeAll = (db: D1Database, { sessionHash, idHashes }: BrowserHashes) =>
  db
    .prepare(
      `DELETE FROM sessions
       WHERE id_hash = ?1 OR browser_hash IN (SELECT value FROM json_each(?2))`,
    )
    .bind(sessionHash, JSON.stringify(idHashes));

// Browser sessions. Only the SHA-256 hash of the session token is stored.
const sessions = (
  db: D1Database,
): Pick<SessionStoreContract, "insert" | "find" | "touch" | "removeAll"> => ({
  insert: (session, browser) =>
    Effect.promise(() =>
      db.batch([
        removeAll(db, browser),
        db
          .prepare(
            `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, browser_hash)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(
            session.idHash,
            session.userId,
            session.createdAt,
            session.lastSeenAt,
            browser.idHashes[0] ?? null,
          ),
      ]),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.sessions.insert")),

  find: (idHash) =>
    Effect.promise(() =>
      db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id_hash = ?1`).bind(idHash).first(),
    ).pipe(
      Effect.flatMap((row) =>
        row === null ? Effect.succeed(Option.none()) : Effect.map(decodeSession(row), Option.some),
      ),
      Effect.orDie,
      Effect.withSpan("d1.sessions.find"),
    ),

  touch: (idHash, lastSeenAt) =>
    Effect.promise(() =>
      db
        .prepare("UPDATE sessions SET last_seen_at = ?2 WHERE id_hash = ?1 AND last_seen_at < ?2")
        .bind(idHash, lastSeenAt)
        .run(),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.sessions.touch")),

  removeAll: (browser) =>
    Effect.promise(() => removeAll(db, browser).run()).pipe(
      Effect.asVoid,
      Effect.withSpan("d1.sessions.remove_all"),
    ),
});

const endedSessions = (
  db: D1Database,
): Pick<SessionStoreContract, "removeAllOf" | "removeUnused" | "purgeSessions"> => ({
  removeAllOf: (userId) =>
    Effect.promise(() =>
      db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId).run(),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.sessions.remove_all_of")),

  removeUnused: (idHash, lastSeenAt) =>
    Effect.promise(() =>
      db
        .prepare("DELETE FROM sessions WHERE id_hash = ?1 AND last_seen_at <= ?2")
        .bind(idHash, lastSeenAt)
        .run(),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.sessions.remove_unused")),

  purgeSessions: (usedUntil, madeUntil) =>
    Effect.promise(() =>
      db
        .prepare("DELETE FROM sessions WHERE last_seen_at <= ?1 OR created_at <= ?2")
        .bind(usedUntil, madeUntil)
        .run(),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.sessions.purge")),
});

const operator = (db: D1OneByOne): Pick<SessionStoreContract, "removeSome" | "removeAttempts"> => ({
  removeSome: (atMost) =>
    Effect.promise(() =>
      db
        .prepare(
          `DELETE FROM sessions WHERE id_hash IN (
             SELECT id_hash FROM sessions LIMIT CAST(?1 AS INTEGER))
           RETURNING 1`,
        )
        .bind(atMost)
        .all(),
    ).pipe(
      Effect.map(({ results }) => results.length),
      Effect.withSpan("d1.sessions.remove_some"),
    ),

  removeAttempts: Effect.promise(() =>
    db.prepare("DELETE FROM login_attempts RETURNING 1").all(),
  ).pipe(
    Effect.map(({ results }) => results.length),
    Effect.withSpan("d1.login_attempts.remove_all"),
  ),
});

export const d1SessionStore = (db: D1Database): Layer.Layer<SessionStore> =>
  Layer.succeed(SessionStore)({
    ...loginAttempts(db),
    ...sessions(db),
    ...endedSessions(db),
    ...operator(db),
  });

// For a person in a terminal. Every other method of the store dies, and sends nothing.
export const d1SessionOperator = (db: D1OneByOne): Layer.Layer<SessionStore> =>
  Layer.mock(SessionStore)(operator(db));

const IdentityRow = Schema.Struct({ userId: UserId });
const decodeFound = Schema.decodeUnknownEffect(Schema.Array(IdentityRow));
const decodeSaved = Schema.decodeUnknownEffect(Schema.Tuple([IdentityRow]));

const userOf = (db: D1Database, { issuer, subject }: Identity) =>
  db
    .prepare("SELECT user_id AS userId FROM identities WHERE issuer = ?1 AND subject = ?2")
    .bind(issuer, subject);

export const d1IdentityStore = (db: D1Database): Layer.Layer<IdentityStore> =>
  Layer.succeed(IdentityStore)({
    find: (identity) =>
      Effect.promise(() => userOf(db, identity).all()).pipe(
        Effect.flatMap(({ results }) => decodeFound(results)),
        Effect.map(([row]) => Option.map(Option.fromNullishOr(row), ({ userId }) => userId)),
        Effect.orDie,
        Effect.withSpan("d1.identities.find"),
      ),

    make: (identity, candidate) =>
      Effect.promise(() =>
        db.batch([
          // Never OR REPLACE: it removes the row that is there, and no trigger sees it.
          db
            .prepare(
              `INSERT INTO identities (issuer, subject, user_id) VALUES (?1, ?2, ?3)
               ON CONFLICT (issuer, subject) DO NOTHING`,
            )
            .bind(identity.issuer, identity.subject, candidate),
          userOf(db, identity),
        ]),
      ).pipe(
        Effect.flatMap(([, saved]) => decodeSaved(saved?.results)),
        Effect.map(([{ userId }]) => userId),
        Effect.orDie,
        Effect.withSpan("d1.identities.make"),
      ),
  });
