import { Effect, Layer, Schema } from "effect";

import { firstOrder, newOrder, Order, OrderStore } from "./orders.ts";

export const ORDERS_TABLE = `CREATE TABLE orders ( -- allow: nobody signs in to order
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  item TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  charge_key TEXT NOT NULL,
  charge_id TEXT
) STRICT;`;

const decodeOrders = Schema.decodeUnknownEffect(Schema.Array(Order));

export const d1OrderStore = (db: D1Database): Layer.Layer<OrderStore> =>
  Layer.succeed(OrderStore)({
    place: (key, item) =>
      Effect.suspend(() => {
        const { id, chargeKey } = newOrder(item);

        return Effect.promise(() =>
          db.batch([
            db
              .prepare(
                `INSERT INTO orders (id, request_key, item, quantity, charge_key)
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (request_key) DO NOTHING`,
              )
              .bind(id, key, item.item, item.quantity, chargeKey),
            db
              .prepare(
                `SELECT id, item, quantity, charge_key AS chargeKey, charge_id AS chargeId
                 FROM orders WHERE request_key = ?1 AND item = ?2 AND quantity = ?3`,
              )
              .bind(key, item.item, item.quantity),
          ]),
        );
      }).pipe(
        Effect.flatMap((results) => decodeOrders(results[1]?.results)),
        Effect.orDie,
        Effect.flatMap(([order]) => firstOrder(order)),
      ),

    saveCharge: (id, chargeId) =>
      Effect.promise(() =>
        db.prepare("UPDATE orders SET charge_id = ?2 WHERE id = ?1").bind(id, chargeId).run(),
      ).pipe(Effect.asVoid),

    count: Effect.promise(() =>
      db.prepare("SELECT count(*) AS n FROM orders").first<number>("n"),
    ).pipe(Effect.map((n) => n ?? 0)),
  });
