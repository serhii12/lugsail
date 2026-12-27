import { Effect, Layer, Schema } from "effect";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { type OrderRows, orderStoreContract } from "../contracts/order-store.ts";
import { eraseContract } from "../contracts/payments-erase.ts";
import { paymentsContract } from "../contracts/payments.ts";
import { createPostgres } from "../support/postgres.ts";
import { openPurchases } from "../support/purchases.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

const decodePayment = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.Struct({ payment: Schema.NullOr(Schema.String) })]),
);

const client = () => postgresClient(database.app);

const stores = () =>
  Layer.merge(postgresOrderStore, postgresJobStore).pipe(Layer.provide(client()), Layer.orDie);

const events: OrderRows["events"] = (id) =>
  withConnection(database.app, (sql) =>
    Effect.map(sql`SELECT name FROM order_events WHERE order_id = ${id} ORDER BY id`, (rows) =>
      decodeNames(rows).map(({ name }) => name),
    ),
  );

const keys = () => postgresIdempotencyStore.pipe(Layer.provide(client()), Layer.orDie);

paymentsContract(stores, keys, events);

eraseContract(
  (parts) => openPurchases({ stores: stores(), keys: keys(), events, ...parts }),
  (statement) => withConnection(database.owner, (sql) => sql.unsafe(statement)),
  {
    jobs: `DELETE FROM jobs WHERE cause IN (SELECT id FROM orders WHERE lower(email) = lower('<address>'))
  OR strpos(lower(input), lower('"<address>"')) > 0
  OR id IN (SELECT job_id FROM job_steps WHERE strpos(lower(output), lower('"<address>"')) > 0)`,
    orders: `UPDATE orders SET email = NULL, input = '{}'
WHERE lower(email) = lower('<address>') OR strpos(lower(input), lower('"<address>"')) > 0`,
  },
);

it("gives the app no right to touch what a buyer typed", async () => {
  const id = newPublicId();

  await expect(
    withConnection(database.app, (sql) => sql`UPDATE orders SET input = '{}' WHERE id = ${id}`),
  ).rejects.toThrow("permission denied");
});

orderStoreContract(
  stores,
  {
    events,
    paymentId: (id) =>
      withConnection(database.app, (sql) =>
        Effect.map(
          sql`SELECT payment_id AS payment FROM orders WHERE id = ${id}`,
          (rows) => decodePayment(rows)[0].payment,
        ),
      ),
  },
  {
    set: (id, columns) =>
      withConnection(database.app, (sql) =>
        Effect.asVoid(sql`UPDATE orders SET ${sql.update(columns)} WHERE id = ${id}`),
      ),
    setAsOwner: (id, columns) =>
      withConnection(database.owner, (sql) =>
        Effect.asVoid(sql`UPDATE orders SET ${sql.update(columns)} WHERE id = ${id}`),
      ),
    remove: (id) =>
      withConnection(database.app, (sql) =>
        Effect.asVoid(sql`DELETE FROM orders WHERE id = ${id}`),
      ),
  },
);
