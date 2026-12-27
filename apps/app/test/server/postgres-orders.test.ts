import { Effect, Layer, Option, Schema } from "effect";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { migrationFiles } from "../../database/postgres/migrations.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { startJobAgain } from "../../src/server/business/jobs/start/postgres.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { failedJobsHoldContract } from "../contracts/failed-jobs-hold.ts";
import { operationsContract } from "../contracts/operations-queries.ts";
import { moveTo, newJob, newOrder, NOW } from "../contracts/order-database.ts";
import { type OrderRows, orderStoreContract } from "../contracts/order-store.ts";
import { eraseContract } from "../contracts/payments-erase.ts";
import { paymentsContract } from "../contracts/payments.ts";
import { createPostgres, duringTransaction } from "../support/postgres.ts";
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

failedJobsHoldContract(stores, {
  files: migrationFiles(),
  // A migration runs as the owner of the tables.
  run: (statement) => withConnection(database.owner, (sql) => sql.unsafe(statement)),
  no: "false",
});

paymentsContract(stores, keys, events);

eraseContract({
  stores,
  inGuide: /^```sql\n([^]*?);\n```$/gmu,
  open: (parts) => openPurchases({ stores: stores(), keys: keys(), events, ...parts }),
  run: (statement) => withConnection(database.owner, (sql) => sql.unsafe(statement)),
});

// As psql does it: one connection for all of them, so BEGIN, the setting and COMMIT hold.
const inOneSession = (url: string, statements: ReadonlyArray<string>) =>
  withConnection(url, (sql) =>
    Effect.scoped(
      Effect.flatMap(sql.reserve, (session) =>
        Effect.forEach(statements, (each) => session.executeUnprepared(each, [], undefined)),
      ),
    ),
  );

operationsContract({
  inGuide: /^```sql\n([^]*?);\n```$/gmu,
  commands: 17,
  open: (parts) => openPurchases({ stores: stores(), keys: keys(), events, ...parts }),
  roles: {
    "the app role": (statements) => inOneSession(database.app, statements),
    "the owner role": (statements) => inOneSession(database.owner, statements),
    "the superuser": (statements) => inOneSession(database.superuser, statements),
  },
  admin: (statements) => inOneSession(database.superuser, statements),
  seed: (statements) => inOneSession(database.superuser, ["BEGIN", ...statements, "COMMIT"]),
  now: "now()",
});

const inStores = <A>(use: Effect.Effect<A, unknown, OrderStore | JobStore>) =>
  Effect.runPromise(Effect.provide(use, stores()));

it("adds no mail to an address while an erase of it still runs", async () => {
  const order = newOrder();
  const address = `${order.id}@b.example`;
  const job = newJob();

  await inStores(
    OrderStore.use((store) =>
      Effect.gen(function* () {
        yield* store.open(order, NOW);
        yield* store.attach(order.id, `cs_${order.id}`);
        yield* store.move({ id: order.id, version: 1 }, { ...moveTo("paid"), email: address }, NOW);
      }),
    ),
  );

  await duringTransaction(
    database.superuser,
    (sql) => sql`UPDATE orders SET email = NULL, input = '{}' WHERE id = ${order.id}`,
    [() => inStores(OrderStore.use((store) => store.startMail(address, job)))],
  );
  expect(await inStores(JobStore.use((store) => store.find(job.id)))).toEqual(Option.none());
});

it("starts one job of a series when two repairs run at the same moment", async () => {
  const series = crypto.randomUUID();
  const again = { series, atMost: 3 };
  const [first, second] = [newJob(), newJob()];

  await duringTransaction(
    database.superuser,
    (sql) =>
      Effect.forEach(startJobAgain(sql, { ...first, cause: `${series}/1` }, again), (each) => each),
    [
      () =>
        inStores(
          OrderStore.use((store) => store.startJobs([{ ...second, cause: `${series}/2`, again }])),
        ),
    ],
  );

  const found = await inStores(
    JobStore.use((store) => Effect.forEach([first.id, second.id], store.find)),
  );

  expect(found.map(Option.isSome)).toEqual([true, false]);
});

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
