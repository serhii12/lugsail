import { Effect, Schema } from "effect";

import type { OrderStoreContract } from "../../store.ts";
import { MAX_ADDRESSES, MAX_LINKS } from "../kept.ts";

const decodeAddresses = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ email: Schema.String })),
);

export const savedAddresses =
  (db: D1Database): OrderStoreContract["savedAddresses"] =>
  (address) =>
    Effect.promise(() =>
      db
        .prepare(
          `SELECT DISTINCT email FROM orders WHERE status = 'paid' AND lower(email) = ?1
           ORDER BY email LIMIT ?2`,
        )
        .bind(address, MAX_ADDRESSES)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodeAddresses(results)),
      Effect.map((rows) => rows.map(({ email }) => email)),
      Effect.orDie,
      Effect.withSpan("d1.orders.savedAddresses"),
    );

const decodePages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ page: Schema.String })),
);

export const paidPages =
  (db: D1Database): OrderStoreContract["paidPages"] =>
  (address) =>
    Effect.promise(() =>
      db
        .prepare(
          `SELECT page FROM orders WHERE status = 'paid' AND lower(email) = lower(?1) AND email = ?1
           ORDER BY paid_at DESC LIMIT ?2`,
        )
        .bind(address, MAX_LINKS)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodePages(results)),
      Effect.map((rows) => rows.map(({ page }) => page)),
      Effect.orDie,
      Effect.withSpan("d1.orders.paidPages"),
    );
