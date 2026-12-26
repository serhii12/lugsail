import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { oneStep } from "../../src/server/foundation/postgres.ts";
import { firstOrder, newOrder, Order, OrderStore } from "./orders.ts";

export const ORDERS_TABLE = [
  `CREATE TABLE orders (
     id text PRIMARY KEY,
     request_key uuid NOT NULL UNIQUE,
     item text NOT NULL,
     quantity integer NOT NULL,
     charge_key uuid NOT NULL,
     charge_started boolean NOT NULL DEFAULT false,
     charge_id text
   )`,
  "GRANT SELECT, INSERT, UPDATE ON orders TO lugsail_app",
];

const decodeOrders = Schema.decodeUnknownEffect(Schema.Array(Order));
const decodeCount = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ n: Schema.Int })]));

export const postgresOrderStore: Layer.Layer<OrderStore, never, SqlClient> = Layer.effect(
  OrderStore,
)(
  Effect.map(SqlClient, (sql) => ({
    place: (key, item) =>
      Effect.suspend(() => {
        const { id, chargeKey } = newOrder(item);

        return oneStep(sql, [
          sql`INSERT INTO orders (id, request_key, item, quantity, charge_key)
              VALUES (${id}, ${key}, ${item.item}, ${item.quantity}, ${chargeKey})
              ON CONFLICT (request_key) DO NOTHING`,
          sql`SELECT id, item, quantity, charge_key AS "chargeKey", charge_id AS "chargeId"
              FROM orders
              WHERE request_key = ${key} AND item = ${item.item} AND quantity = ${item.quantity}`,
        ]);
      }).pipe(
        Effect.flatMap(([, rows]) => decodeOrders(rows)),
        Effect.orDie,
        Effect.flatMap(([order]) => firstOrder(order)),
      ),

    startCharge: (id) =>
      oneStep(sql, [
        sql`UPDATE orders SET charge_started = true WHERE id = ${id} AND NOT charge_started
            RETURNING id`,
      ]).pipe(
        Effect.map(([rows]) => rows?.length === 1),
        Effect.orDie,
      ),

    saveCharge: (id, chargeId) =>
      oneStep(sql, [sql`UPDATE orders SET charge_id = ${chargeId} WHERE id = ${id}`]).pipe(
        Effect.asVoid,
        Effect.orDie,
      ),

    count: sql`SELECT count(*)::int AS n FROM orders`.pipe(
      Effect.flatMap(decodeCount),
      Effect.map(([{ n }]) => n),
      Effect.orDie,
    ),
  })),
);
