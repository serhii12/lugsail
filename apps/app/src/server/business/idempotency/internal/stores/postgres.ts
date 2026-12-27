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
    claimedAt: Schema.Number,
    answer: Schema.NullOr(Schema.String),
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

  return saved.answer === null
    ? { state: "in-progress", lapsesAt: saved.claimedAt + CLAIM_LAPSE_MS }
    : { state: "replay", answer: saved.answer };
};

// Skips rows that another cleanup holds, so a claim must treat an expired row as free.
const dropExpired = (sql: SqlClient, now: number) =>
  sql`DELETE FROM idempotency_keys WHERE (user_id, request_key) IN (
        SELECT user_id, request_key FROM idempotency_keys
        WHERE claimed_at < ${timestamp(now - IDEMPOTENCY_TTL_MS)}
        FOR UPDATE SKIP LOCKED)`;

const claimKey =
  (sql: SqlClient): IdempotencyContract["claim"] =>
  (userId, key, fingerprint, now) =>
    // The ID is made when the effect runs, so running the same effect again is a new claim.
    Effect.suspend(() => {
      const claimId = crypto.randomUUID();
      const expired = timestamp(now - IDEMPOTENCY_TTL_MS);
      const lapsed = timestamp(now - CLAIM_LAPSE_MS);

      return oneStep(sql, [
        dropExpired(sql, now),
        // The conflict locks the row even when WHERE is false, so the SELECT below always finds it.
        sql`INSERT INTO idempotency_keys AS saved
            (user_id, request_key, fingerprint, claim_id, claimed_at)
          VALUES (${userId}, ${key}, ${fingerprint}, ${claimId}, ${timestamp(now)})
          ON CONFLICT (user_id, request_key) DO UPDATE
          SET fingerprint = excluded.fingerprint, claim_id = excluded.claim_id,
              claimed_at = excluded.claimed_at, body = NULL
          WHERE saved.claimed_at < ${expired}
             OR (saved.body IS NULL AND saved.fingerprint = excluded.fingerprint
                 AND saved.claimed_at <= ${lapsed})`,
        sql`SELECT fingerprint, claim_id AS "claimId", body AS answer,
                 (extract(epoch FROM claimed_at) * 1000)::float8 AS "claimedAt"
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
      complete: (userId, key, claimId, answer) =>
        oneStep(sql, [
          sql`UPDATE idempotency_keys
                SET body = ${answer}
                WHERE user_id = ${userId} AND request_key = ${key} AND claim_id = ${claimId}
                  AND body IS NULL`,
        ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.idempotency_keys.complete")),

      release: (userId, key, claimId) =>
        oneStep(sql, [
          sql`DELETE FROM idempotency_keys
                WHERE user_id = ${userId} AND request_key = ${key} AND claim_id = ${claimId}
                  AND body IS NULL`,
        ]).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.idempotency_keys.release")),

      purge: (now) =>
        oneStep(sql, [dropExpired(sql, now)]).pipe(
          Effect.asVoid,
          Effect.orDie,
          Effect.withSpan("postgres.idempotency_keys.purge"),
        ),
    })),
  );
