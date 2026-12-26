// business/storage: IdempotencyStore on Cloudflare D1. Parameterized SQL only.
import { Effect, Layer, Schema } from "effect";

import { type Claim, IDEMPOTENCY_TTL_MS, IdempotencyStore } from "../store.ts";

const SavedKey = Schema.Struct({
  fingerprint: Schema.String,
  status: Schema.NullOr(Schema.Finite),
  body: Schema.NullOr(Schema.String),
});

const decodeSavedKey = Schema.decodeUnknownEffect(SavedKey);

const toClaim = (saved: typeof SavedKey.Type, fingerprint: string): Claim => {
  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  return saved.status === null || saved.body === null
    ? { state: "in-progress" }
    : { state: "replay", status: saved.status, body: saved.body };
};

export const d1IdempotencyStore = (db: D1Database): Layer.Layer<IdempotencyStore> =>
  Layer.succeed(IdempotencyStore)({
    // INSERT ... ON CONFLICT DO NOTHING is one statement. Only one request inserts the row.
    claim: (userId, key, fingerprint, now) =>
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
                    `SELECT fingerprint, status, body FROM idempotency_keys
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
      ),

    complete: (userId, key, status, body) =>
      Effect.promise(() =>
        db
          .prepare(
            `UPDATE idempotency_keys SET status = ?3, body = ?4
             WHERE user_id = ?1 AND request_key = ?2`,
          )
          .bind(userId, key, status, body)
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
