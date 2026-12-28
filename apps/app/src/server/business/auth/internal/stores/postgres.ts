import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { oneStep, timestamp } from "../../../../foundation/postgres.ts";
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

const firstAttempt = Schema.decodeUnknownEffect(Schema.Array(LoginAttempt));
const firstSession = Schema.decodeUnknownEffect(Schema.Array(SavedSession));
const decodeCount = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ n: Schema.Int })]));

const loginAttempts = (
  sql: SqlClient,
): Pick<SessionStoreContract, "saveAttempt" | "takeAttempt" | "purgeAttempts"> => ({
  saveAttempt: (attempt, now) =>
    oneStep(sql, [
      // Two sign-ins at once would otherwise wait for each other's cleanup.
      sql`DELETE FROM login_attempts WHERE state IN (
            SELECT state FROM login_attempts WHERE expires_at < ${timestamp(now)}
            FOR UPDATE SKIP LOCKED)`,
      sql`INSERT INTO login_attempts (state, nonce, code_verifier, return_to, expires_at)
          VALUES (${attempt.state}, ${attempt.nonce}, ${attempt.codeVerifier},
                  ${attempt.returnTo}, ${timestamp(attempt.expiresAt)})`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.login_attempts.save")),

  takeAttempt: (state) =>
    oneStep(sql, [
      sql`DELETE FROM login_attempts WHERE state = ${state}
          RETURNING state, nonce, code_verifier AS "codeVerifier", return_to AS "returnTo",
                    (extract(epoch FROM expires_at) * 1000)::float8 AS "expiresAt"`,
    ]).pipe(
      Effect.flatMap(([rows]) => firstAttempt(rows)),
      Effect.map(([attempt]) => Option.fromNullishOr(attempt)),
      Effect.orDie,
      Effect.withSpan("postgres.login_attempts.take"),
    ),

  purgeAttempts: (expiredBefore) =>
    oneStep(sql, [
      sql`DELETE FROM login_attempts WHERE state IN (
            SELECT state FROM login_attempts WHERE expires_at < ${timestamp(expiredBefore)}
            FOR UPDATE SKIP LOCKED)`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.login_attempts.purge")),
});

const removeAll = (sql: SqlClient, { sessionHash, idHashes }: BrowserHashes) =>
  sql`DELETE FROM sessions
      WHERE id_hash = ${sessionHash} OR ${sql.in("browser_hash", idHashes)}`;

const sessions = (
  sql: SqlClient,
): Pick<
  SessionStoreContract,
  "insert" | "find" | "touch" | "removeAll" | "removeAllOf" | "removeUnused" | "purgeSessions"
> => ({
  insert: (session, browser) =>
    oneStep(sql, [
      removeAll(sql, browser),
      // The DELETE does not see a sign-in that is not committed yet. The unique index does.
      sql`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, browser_hash)
          VALUES (${session.idHash}, ${session.userId}, ${timestamp(session.createdAt)},
                  ${timestamp(session.lastSeenAt)}, ${browser.idHashes[0] ?? null})
          ON CONFLICT (browser_hash) DO UPDATE
          SET id_hash = excluded.id_hash, user_id = excluded.user_id,
              created_at = excluded.created_at, last_seen_at = excluded.last_seen_at`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.sessions.insert")),

  find: (idHash) =>
    oneStep(sql, [
      sql`SELECT id_hash AS "idHash", user_id AS "userId",
                 (extract(epoch FROM created_at) * 1000)::float8 AS "createdAt",
                 (extract(epoch FROM last_seen_at) * 1000)::float8 AS "lastSeenAt"
          FROM sessions WHERE id_hash = ${idHash}`,
    ]).pipe(
      Effect.flatMap(([rows]) => firstSession(rows)),
      Effect.map(([session]) => Option.fromNullishOr(session)),
      Effect.orDie,
      Effect.withSpan("postgres.sessions.find"),
    ),

  touch: (idHash, lastSeenAt) =>
    oneStep(sql, [
      sql`UPDATE sessions SET last_seen_at = ${timestamp(lastSeenAt)}
          WHERE id_hash = ${idHash} AND last_seen_at < ${timestamp(lastSeenAt)}`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.sessions.touch")),

  removeAll: (browser) =>
    oneStep(sql, [removeAll(sql, browser)]).pipe(
      Effect.asVoid,
      Effect.orDie,
      Effect.withSpan("postgres.sessions.remove_all"),
    ),

  removeAllOf: (userId) =>
    oneStep(sql, [sql`DELETE FROM sessions WHERE user_id = ${userId}`]).pipe(
      Effect.asVoid,
      Effect.orDie,
      Effect.withSpan("postgres.sessions.remove_all_of"),
    ),

  removeUnused: (idHash, lastSeenAt) =>
    oneStep(sql, [
      sql`DELETE FROM sessions
          WHERE id_hash = ${idHash} AND last_seen_at <= ${timestamp(lastSeenAt)}`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.sessions.remove_unused")),

  purgeSessions: (usedUntil, madeUntil) =>
    oneStep(sql, [
      sql`DELETE FROM sessions
          WHERE last_seen_at <= ${timestamp(usedUntil)} OR created_at <= ${timestamp(madeUntil)}`,
    ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.sessions.purge")),
});

const operator = (sql: SqlClient): Pick<SessionStoreContract, "removeSome" | "removeAttempts"> => ({
  removeSome: (atMost) =>
    oneStep(sql, [
      // Postgres can still think that the table is empty. It then compares each session with each picked one,
      // which can take longer than the time limit. This leaves it a hash join, and ends with the transaction.
      sql`SELECT set_config('enable_nestloop', 'off', true)`,
      // FOR UPDATE waits for a sign-out or a cleanup at the same moment, and then takes other rows in place
      // of the ones that are gone. Without it, a step could end fewer while sessions are left.
      sql`WITH picked AS MATERIALIZED (SELECT id_hash FROM sessions LIMIT ${atMost} FOR UPDATE),
          deleted AS (
            DELETE FROM sessions WHERE id_hash IN (SELECT id_hash FROM picked) RETURNING 1)
          SELECT count(*)::int AS n FROM deleted`,
    ]).pipe(
      Effect.flatMap(([, rows]) => decodeCount(rows)),
      Effect.map(([{ n }]) => n),
      Effect.orDie,
      Effect.withSpan("postgres.sessions.remove_some"),
    ),

  removeAttempts: oneStep(sql, [
    sql`WITH deleted AS (DELETE FROM login_attempts RETURNING 1)
        SELECT count(*)::int AS n FROM deleted`,
  ]).pipe(
    Effect.flatMap(([rows]) => decodeCount(rows)),
    Effect.map(([{ n }]) => n),
    Effect.orDie,
    Effect.withSpan("postgres.login_attempts.remove_all"),
  ),
});

export const postgresSessionStore: Layer.Layer<SessionStore, never, SqlClient> = Layer.effect(
  SessionStore,
)(Effect.map(SqlClient, (sql) => ({ ...loginAttempts(sql), ...sessions(sql), ...operator(sql) })));

const IdentityRow = Schema.Struct({ userId: UserId });
const decodeFound = Schema.decodeUnknownEffect(Schema.Array(IdentityRow));
const decodeSaved = Schema.decodeUnknownEffect(Schema.Tuple([IdentityRow]));

const userOf = (sql: SqlClient, { issuer, subject }: Identity) =>
  sql`SELECT user_id AS "userId" FROM identities WHERE issuer = ${issuer} AND subject = ${subject}`;

export const postgresIdentityStore: Layer.Layer<IdentityStore, never, SqlClient> = Layer.effect(
  IdentityStore,
)(
  Effect.map(SqlClient, (sql) => ({
    find: (identity) =>
      oneStep(sql, [userOf(sql, identity)]).pipe(
        Effect.flatMap(([rows]) => decodeFound(rows)),
        Effect.map(([row]) => Option.map(Option.fromNullishOr(row), ({ userId }) => userId)),
        Effect.orDie,
        Effect.withSpan("postgres.identities.find"),
      ),

    make: (identity, candidate) =>
      oneStep(sql, [
        sql`INSERT INTO identities (issuer, subject, user_id)
            VALUES (${identity.issuer}, ${identity.subject}, ${candidate})
            ON CONFLICT (issuer, subject) DO NOTHING`,
        // Apart, because one statement cannot see the row of a call that won while it ran.
        userOf(sql, identity),
      ]).pipe(
        Effect.flatMap(([, rows]) => decodeSaved(rows)),
        Effect.map(([{ userId }]) => userId),
        Effect.orDie,
        Effect.withSpan("postgres.identities.make"),
      ),
  })),
);
