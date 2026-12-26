import { Schema } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { orderStoreContract } from "../contracts/order-store.ts";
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

orderStoreContract(() => d1OrderStore(database.db), {
  set: async (id, columns) => {
    const names = Object.keys(columns).map((name, index) => `${name} = ?${index + 2}`);

    await database.db
      .prepare(`UPDATE orders SET ${names.join(", ")} WHERE id = ?1`)
      .bind(id, ...Object.values(columns))
      .run();
  },
  events: async (id) => {
    const { results } = await database.db
      .prepare("SELECT name FROM order_events WHERE order_id = ?1 ORDER BY id")
      .bind(id)
      .all();

    return decodeNames(results).map(({ name }) => name);
  },
});

paymentsContract(() => d1OrderStore(database.db));
