import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { oneStep, timestamp } from "../../../../foundation/postgres.ts";
import {
  type Claim,
  CLAIM_LAPSE_MS,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../idempotency.ts";

const SavedKeys = Schema.Tuple([
  Schema.Struct({
    fingerprint: Schema.String,
    claimId: Schema.String,
    status: Schema.NullOr(Schema.Finite),
    body: Schema.NullOr(Schema.String),
    contentType: Schema.NullOr(Schema.String),
    location: Schema.NullOr(Schema.String),
    etag: Schema.NullOr(Schema.String),
  }),
]);

type SavedKey = (typeof SavedKeys.Type)[0];

const decodeSavedKeys = Schema.decodeUnknownEffect(SavedKeys);

// `saved` is the row after this request tried to claim it with `claimId`.
const toClaim = (saved: SavedKey, fingerprint: string, claimId: string): Claim => {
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

const claimKey =
  (sql: SqlClient): IdempotencyContract["claim"] =>
  (userId, key, fingerprint, now) =>
    // The ID is made when the effect runs, so running the same effect again is a new claim.
    Effect.suspend(() => {
      const claimId = crypto.randomUUID();
      const expired = timestamp(now - IDEMPOTENCY_TTL_MS);
      const lapsed = timestamp(now - CLAIM_LAPSE_MS);

      return oneStep(sql, [
        // Skips rows that another cleanup holds, so the claim below must treat an expired row as free.
        sql`DELETE FROM idempotency_keys WHERE (user_id, request_key) IN (
            SELECT user_id, request_key FROM idempotency_keys WHERE claimed_at < ${expired}
            FOR UPDATE SKIP LOCKED)`,
        // The conflict locks the row even when WHERE is false, so the SELECT below always finds it.
        sql`INSERT INTO idempotency_keys AS saved
            (user_id, request_key, fingerprint, claim_id, claimed_at)
          VALUES (${userId}, ${key}, ${fingerprint}, ${claimId}, ${timestamp(now)})
          ON CONFLICT (user_id, request_key) DO UPDATE
          SET fingerprint = excluded.fingerprint, claim_id = excluded.claim_id,
              claimed_at = excluded.claimed_at, status = NULL, body = NULL,
              content_type = NULL, location = NULL, etag = NULL
          WHERE saved.claimed_at < ${expired}
             OR (saved.status IS NULL AND saved.fingerprint = excluded.fingerprint
                 AND saved.claimed_at <= ${lapsed})`,
        sql`SELECT fingerprint, claim_id AS "claimId", status, body,
                 content_type AS "contentType", location, etag
          FROM idempotency_keys WHERE user_id = ${userId} AND request_key = ${key}`,
      ]).pipe(
        Effect.flatMap(([, , rows]) => decodeSavedKeys(rows)),
        Effect.map(([saved]) => toClaim(saved, fingerprint, claimId)),
        Effect.orDie,
        Effect.withSpan("postgres.idempotency_keys.claim"),
      );
    });

export const postgresIdempotencyStore: Layer.Layer<IdempotencyStore, never, SqlClient> =
  Layer.effect(IdempotencyStore)(
    Effect.map(SqlClient, (sql) => ({
      claim: claimKey(sql),

      // Both writes name the claim, so a request that lost its claim changes nothing.
      complete: (userId, key, claimId, response) =>
        oneStep(sql, [
          sql`UPDATE idempotency_keys
                SET status = ${response.status}, body = ${response.body},
                    content_type = ${response.contentType}, location = ${response.location},
                    etag = ${response.etag}
                WHERE user_id = ${userId} AND request_key = ${key} AND claim_id = ${claimId}
                  AND status IS NULL`,
        ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.idempotency_keys.complete")),

      release: (userId, key, claimId) =>
        oneStep(sql, [
          sql`DELETE FROM idempotency_keys
                WHERE user_id = ${userId} AND request_key = ${key} AND claim_id = ${claimId}
                  AND status IS NULL`,
        ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.idempotency_keys.release")),
    })),
  );
