// business/storage: IdempotencyStore on Cloudflare D1. Parameterized SQL only.
import { Effect, Layer, Schema } from "effect";

import { randomToken } from "../../../../foundation/crypto.ts";
import {
  type Claim,
  CLAIM_LAPSE_MS,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../idempotency.ts";

const SavedKey = Schema.Struct({
  fingerprint: Schema.String,
  claimId: Schema.String,
  status: Schema.NullOr(Schema.Finite),
  body: Schema.NullOr(Schema.String),
  contentType: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String),
  etag: Schema.NullOr(Schema.String),
});

const decodeSavedKey = Schema.decodeUnknownEffect(SavedKey);

const COLUMNS =
  "fingerprint, claim_id AS claimId, status, body, content_type AS contentType, location, etag";

// `saved` is the row after this request tried to claim it with `claimId`.
const toClaim = (saved: typeof SavedKey.Type, fingerprint: string, claimId: string): Claim => {
  if (saved.claimId === claimId) {
    return { state: "claimed", claimId };
  }

  if (saved.fingerprint !== fingerprint) {
    return { state: "mismatch" };
  }

  const { status, body, contentType, location, etag } = saved;

  return status === null || body === null
    ? { state: "in-progress" }
    : { state: "replay", response: { status, body, contentType, location, etag } };
};

// One batch is one transaction: drop old keys, claim, read the row back. The claim is one
// statement, so only one request gets a free key, and only one takes over a lapsed one.
const claimKey =
  (db: D1Database): IdempotencyContract["claim"] =>
  (userId, key, fingerprint, now) =>
    // The ID is made when the effect runs, so running the same effect again is a new claim.
    Effect.suspend(() => {
      const claimId = randomToken();

      return Effect.promise(() =>
        db.batch([
          db
            .prepare("DELETE FROM idempotency_keys WHERE claimed_at < ?1")
            .bind(now - IDEMPOTENCY_TTL_MS),
          db
            .prepare(
              `INSERT INTO idempotency_keys (user_id, request_key, fingerprint, claim_id, claimed_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (user_id, request_key) DO UPDATE
             SET claim_id = excluded.claim_id, claimed_at = excluded.claimed_at
             WHERE status IS NULL AND fingerprint = excluded.fingerprint AND claimed_at <= ?6`,
            )
            .bind(userId, key, fingerprint, claimId, now, now - CLAIM_LAPSE_MS),
          db
            .prepare(
              `SELECT ${COLUMNS} FROM idempotency_keys WHERE user_id = ?1 AND request_key = ?2`,
            )
            .bind(userId, key),
        ]),
      ).pipe(
        Effect.flatMap((results) => decodeSavedKey(results[2]?.results[0])),
        Effect.map((saved) => toClaim(saved, fingerprint, claimId)),
        Effect.orDie,
        Effect.withSpan("d1.idempotency_keys.claim"),
      );
    });

// Both writes name the claim, so a request that lost its claim changes nothing.
export const d1IdempotencyStore = (db: D1Database): Layer.Layer<IdempotencyStore> =>
  Layer.succeed(IdempotencyStore)({
    claim: claimKey(db),

    complete: (userId, key, claimId, response) =>
      Effect.promise(() =>
        db
          .prepare(
            `UPDATE idempotency_keys
             SET status = ?4, body = ?5, content_type = ?6, location = ?7, etag = ?8
             WHERE user_id = ?1 AND request_key = ?2 AND claim_id = ?3 AND status IS NULL`,
          )
          .bind(
            userId,
            key,
            claimId,
            response.status,
            response.body,
            response.contentType,
            response.location,
            response.etag,
          )
          .run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.idempotency_keys.complete")),

    release: (userId, key, claimId) =>
      Effect.promise(() =>
        db
          .prepare(
            `DELETE FROM idempotency_keys
             WHERE user_id = ?1 AND request_key = ?2 AND claim_id = ?3 AND status IS NULL`,
          )
          .bind(userId, key, claimId)
          .run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.idempotency_keys.release")),
  });
