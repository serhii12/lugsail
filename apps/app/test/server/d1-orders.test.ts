import { Layer, Schema } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { d1IdempotencyStore } from "../../src/server/business/idempotency/internal/stores/d1.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { type OrderRows, orderStoreContract } from "../contracts/order-store.ts";
import { paymentsContract } from "../contracts/payments.ts";
import { createD1 } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

const stores = () => Layer.merge(d1OrderStore(database.db), d1JobStore(database.db));

const events: OrderRows["events"] = async (id) => {
  const { results } = await database.db
    .prepare("SELECT name FROM order_events WHERE order_id = ?1 ORDER BY id")
    .bind(id)
    .all();

  return decodeNames(results).map(({ name }) => name);
};

orderStoreContract(
  stores,
  {
    events,
    paymentId: (id) =>
      database.db
        .prepare("SELECT payment_id FROM orders WHERE id = ?1")
        .bind(id)
        .first<string>("payment_id"),
  },
  {
    set: async (id, columns) => {
      const names = Object.keys(columns).map((name, index) => `${name} = ?${index + 2}`);

      await database.db
        .prepare(`UPDATE orders SET ${names.join(", ")} WHERE id = ?1`)
        .bind(id, ...Object.values(columns))
        .run();
    },
    remove: async (id) => {
      await database.db.prepare("DELETE FROM orders WHERE id = ?1").bind(id).run();
    },
  },
);

paymentsContract(stores, () => d1IdempotencyStore(database.db), events);
