import { Effect, Layer, Schema } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

import { migrationFiles } from "../../database/d1/migrations.ts";
import { d1SessionStore } from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/internal/stores/d1.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { failedJobsHoldContract } from "../contracts/failed-jobs-hold.ts";
import { operationsContract } from "../contracts/operations-queries.ts";
import type { RawOrders } from "../contracts/order-database.ts";
import { type OrderRows, orderStoreContract } from "../contracts/order-store.ts";
import { eraseContract } from "../contracts/payments-erase.ts";
import { paymentsContract } from "../contracts/payments.ts";
import { createD1 } from "../support/d1.ts";
import { openPurchases } from "../support/purchases.ts";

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

const set: RawOrders["set"] = async (id, columns) => {
  const names = Object.keys(columns).map((name, index) => `${name} = ?${index + 2}`);

  await database.db
    .prepare(`UPDATE orders SET ${names.join(", ")} WHERE id = ?1`)
    .bind(id, ...Object.values(columns))
    .run();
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
    set,
    // D1 has one role for everything.
    setAsOwner: set,
    remove: async (id) => {
      await database.db.prepare("DELETE FROM orders WHERE id = ?1").bind(id).run();
    },
  },
);

failedJobsHoldContract(stores, {
  files: migrationFiles(),
  run: async (statement) => (await database.db.prepare(statement).all()).results,
  no: "0",
  // Two steps, and the first one is done.
  refused: { says: "its order is not paid", step: { tries: 0, first_tried_at: null } },
  roles: {
    "the one role": () => ({
      ok: true,
      run: (program) =>
        Effect.runPromise(
          Effect.provide(program, [d1SessionStore(database.db), d1JobStore(database.db)]),
        ),
    }),
  },
});

paymentsContract(stores, () => d1IdempotencyStore(database.db), events);

eraseContract({
  stores,
  inGuide: /^vp exec cf d1 query <database-id> --sql "(.*)"$/gmu,
  open: (parts) =>
    openPurchases({ stores: stores(), keys: d1IdempotencyStore(database.db), events, ...parts }),
  run: async (statement) => (await database.db.prepare(statement).all()).results,
});

const inBatch = async (statements: ReadonlyArray<string>) =>
  (await database.db.batch(statements.map((each) => database.db.prepare(each)))).map(
    ({ results }) => results.map((row) => Object(row)),
  );

operationsContract({
  inGuide: /^vp exec cf d1 query <database-id> --sql "(.*)"$/gmu,
  commands: 14,
  open: (parts) =>
    openPurchases({ stores: stores(), keys: d1IdempotencyStore(database.db), events, ...parts }),
  roles: { "the one role": inBatch },
  admin: inBatch,
  seed: inBatch,
  now: "1",
});
