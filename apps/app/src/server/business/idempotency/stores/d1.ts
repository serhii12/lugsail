// business/storage: IdempotencyStore on Cloudflare D1. Parameterized SQL only.
import { Effect, Layer, Schema } from "effect";

import {
  type Claim,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../store.ts";

const SavedKey = Schema.Struct({
  fingerprint: Schema.String,
  status: Schema.NullOr(Schema.Finite),
  body: Schema.NullOr(Schema.String),
  contentType: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String),
  etag: Schema.NullOr(Schema.String),
});

const decodeSavedKey = Schema.decodeUnknownEffect(SavedKey);

const toClaim = (saved: typeof SavedKey.Type, fingerprint: string): Claim => {
  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  const { status, body, contentType, location, etag } = saved;

  return status === null || body === null
    ? { state: "in-progress" }
    : { state: "replay", response: { status, body, contentType, location, etag } };
};

// INSERT ... ON CONFLICT DO NOTHING is one statement. Only one request inserts the row.
const claimKey =
  (db: D1Database): IdempotencyContract["claim"] =>
  (userId, key, fingerprint, now) =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare("DELETE FROM idempotency_keys WHERE created_at < ?1")
          .bind(now - IDEMPOTENCY_TTL_MS),
        db
          .prepare(
            `INSERT INTO idempotency_keys (user_id, request_key, fingerprint, created_at)
               VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT (user_id, request_key) DO NOTHING
               RETURNING user_id`,
          )
          .bind(userId, key, fingerprint, now),
      ]),
    ).pipe(
      Effect.flatMap(([, inserted]) =>
        (inserted?.results.length ?? 0) > 0
          ? Effect.succeed<Claim>({ state: "claimed" })
          : Effect.promise(() =>
              db
                .prepare(
                  `SELECT fingerprint, status, body, content_type AS contentType, location, etag
                     FROM idempotency_keys
                     WHERE user_id = ?1 AND request_key = ?2`,
                )
                .bind(userId, key)
                .first(),
            ).pipe(
              Effect.flatMap(decodeSavedKey),
              Effect.map((saved) => toClaim(saved, fingerprint)),
            ),
      ),
      Effect.orDie,
      Effect.withSpan("d1.idempotency_keys.claim"),
    );

export const d1IdempotencyStore = (db: D1Database): Layer.Layer<IdempotencyStore> =>
  Layer.succeed(IdempotencyStore)({
    claim: claimKey(db),

    complete: (userId, key, response) =>
      Effect.promise(() =>
        db
          .prepare(
            `UPDATE idempotency_keys SET status = ?3, body = ?4, content_type = ?5, location = ?6, etag = ?7
             WHERE user_id = ?1 AND request_key = ?2`,
          )
          .bind(
            userId,
            key,
            response.status,
            response.body,
            response.contentType,
            response.location,
            response.etag,
          )
          .run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.idempotency_keys.complete")),

    release: (userId, key) =>
      Effect.promise(() =>
        db
          .prepare("DELETE FROM idempotency_keys WHERE user_id = ?1 AND request_key = ?2")
          .bind(userId, key)
          .run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.idempotency_keys.release")),
  });
