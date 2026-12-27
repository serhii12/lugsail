import { Effect, Layer, Option, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { migrationFiles } from "../../database/postgres/migrations.ts";
import { operatorOn } from "../../database/postgres/operator.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { releaseJob, startJobAgain } from "../../src/server/business/jobs/start/postgres.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { failedJobsHoldContract } from "../contracts/failed-jobs-hold.ts";
import { claimOf, held as taken } from "../contracts/job-store.ts";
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
  refused: { says: "It did not finish.", step: {} },
  roles: {
    "the app role": () => operatorOn(database.app),
    "the owner role": () => operatorOn(database.owner),
  },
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

// From a version that was read before, as a late answer of Stripe does.
const moveFrom = (id: PublicId, version: number, status: "paid" | "refunded" | "disputed") =>
  OrderStore.use((store) => store.move({ id, version }, { ...moveTo(status), job: null }, NOW));

// A paid order at version 2, with a job that failed.
const failedJob = async () => {
  const order = newOrder();
  const job = { ...newJob(), name: crypto.randomUUID() };

  await inStores(
    Effect.gen(function* () {
      const [orders, jobs] = [yield* OrderStore, yield* JobStore];

      yield* orders.open(order, NOW);
      yield* orders.attach(order.id, `cs_${order.id}`);
      yield* orders.move({ id: order.id, version: 1 }, { ...moveTo("paid"), job }, NOW);
      const runner = yield* taken(jobs.claim(claimOf(job.name, { now: NOW })));

      yield* jobs.record(runner, { to: "failed", failure: "gone" }, NOW);
    }),
  );

  return { orderId: order.id, jobId: job.id };
};

const setHeld = (id: PublicId, held: boolean) =>
  withConnection(database.app, (sql) => sql`UPDATE jobs SET held = ${held} WHERE id = ${id}`);

const lookAt = async (id: PublicId) => {
  const [row] = await withConnection(
    database.app,
    (sql) => sql`SELECT orders.status, orders.version, jobs.status AS job, jobs.held
                 FROM orders JOIN jobs ON jobs.id = job_id WHERE orders.id = ${id}`,
  );

  return row;
};

// Both moves wait, the one that wins first. The late one comes from the version before.
const raceMoves = (
  { orderId, jobId }: Awaited<ReturnType<typeof failedJob>>,
  version: number,
  [winner, late]: readonly ["paid" | "refunded", "paid" | "disputed"],
) =>
  duringTransaction(
    database.superuser,
    (sql) => sql`SELECT 1 FROM jobs WHERE id = ${jobId} FOR UPDATE`,
    [
      () => inStores(moveFrom(orderId, version, winner)),
      () => inStores(moveFrom(orderId, version - 1, late)),
    ],
  );

const WON = [
  { status: "fulfilled", value: true },
  { status: "fulfilled", value: false },
];

describe("a failed job while its order moves", () => {
  it("is off hold after a won dispute, also when a late answer still says disputed", async () => {
    const both = await failedJob();

    await inStores(moveFrom(both.orderId, 2, "disputed"));

    expect(await raceMoves(both, 3, ["paid", "disputed"])).toEqual(WON);
    expect(await lookAt(both.orderId)).toEqual({
      status: "paid",
      version: 4,
      job: "failed",
      held: false,
    });
  });

  it("is on hold after a refund, also when a late answer still says paid", async () => {
    const both = await failedJob();

    await inStores(moveFrom(both.orderId, 2, "disputed"));
    await inStores(moveFrom(both.orderId, 3, "paid"));
    // A late let-go does something only when it finds a hold.
    await setHeld(both.jobId, true);

    expect(await raceMoves(both, 4, ["refunded", "paid"])).toEqual(WON);
    expect(await lookAt(both.orderId)).toEqual({
      status: "refunded",
      version: 5,
      job: "failed",
      held: true,
    });
  });

  it("gets no hold from the migration when a dispute is won in the same moment", async () => {
    const { orderId, jobId } = await failedJob();
    const file = migrationFiles().find(({ name }) => name === "0009_failed_jobs_hold.sql");

    await inStores(moveFrom(orderId, 2, "disputed"));
    // As the release before left it.
    await setHeld(jobId, false);

    const ended = await duringTransaction(
      database.superuser,
      (sql) =>
        Effect.andThen(
          sql`UPDATE orders SET status = 'paid', version = version + 1 WHERE id = ${orderId}`,
          Effect.forEach(releaseJob(sql, sql`SELECT ${jobId}::text`, NOW), (each) => each),
        ),
      [() => withConnection(database.owner, (sql) => sql.unsafe(file?.sql ?? ""))],
    );

    expect(ended.map(({ status }) => status)).toEqual(["fulfilled"]);
    expect(await lookAt(orderId)).toEqual({
      status: "paid",
      version: 4,
      job: "failed",
      held: false,
    });
  });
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
