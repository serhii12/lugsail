import { Effect, Layer, Option } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { operatorOn } from "../../database/postgres/operator.ts";
import { operate } from "../../hosting/operator.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { findFailedJob, runJobAgain } from "../../src/server/business/jobs/operator.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { postgresOrderStore } from "../../src/server/business/orders/internal/stores/postgres.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { claimOf, held } from "../contracts/job-store.ts";
import { moveTo, newJob, newOrder } from "../contracts/order-database.ts";
import { createPostgres, duringTransaction } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

const stores = () =>
  Layer.merge(postgresOrderStore, postgresJobStore).pipe(
    Layer.provide(postgresClient(database.app)),
    Layer.orDie,
  );

const inStores = <A>(use: Effect.Effect<A, unknown, OrderStore | JobStore>) =>
  Effect.runPromise(Effect.provide(use, stores()));

// A paid order at version 2, whose job failed.
const failedJob = async () => {
  const now = Date.now();
  const order = newOrder();
  const job = { ...newJob(), name: crypto.randomUUID(), now };

  await inStores(
    Effect.gen(function* () {
      const [orders, jobs] = [yield* OrderStore, yield* JobStore];

      yield* orders.open(order, now);
      yield* orders.attach(order.id, `cs_${order.id}`);
      yield* orders.move({ id: order.id, version: 1 }, { ...moveTo("paid"), job }, now);
      const runner = yield* held(jobs.claim(claimOf(job.name, { now })));

      yield* jobs.record(runner, { to: "failed", failure: "gone" }, now);
    }),
  );

  return { orderId: order.id, job };
};

const rowOf = async (id: string) => {
  const [row] = await withConnection(
    database.app,
    (sql) => sql`SELECT status, held FROM jobs WHERE id = ${id}`,
  );

  return row;
};

describe("a refund and a person who runs the job again, at the same moment", () => {
  it.each([
    ["the refund", [true, "on-hold"], { status: "failed", held: true }],
    ["the person", ["started", true], { status: "waiting", held: true }],
  ])("never run the job of a refunded order when %s comes first", async (first, ended, row) => {
    const { orderId, job } = await failedJob();
    const seen = await inStores(findFailedJob(job.id));

    if (seen.outcome !== "failed") {
      throw new Error("The job did not fail");
    }

    const refund = () =>
      inStores(
        OrderStore.use((store) =>
          store.move({ id: orderId, version: 2 }, { ...moveTo("refunded"), job: null }, Date.now()),
        ),
      );

    const again = () => inStores(Effect.map(runJobAgain(seen), ({ outcome }) => outcome));

    // Both wait for the job, in this order.
    const settled = await duringTransaction<boolean | string>(
      database.superuser,
      (sql) => sql`SELECT 1 FROM jobs WHERE id = ${job.id} FOR UPDATE`,
      first === "the refund" ? [refund, again] : [again, refund],
    );

    expect(settled.map((each) => (each.status === "fulfilled" ? each.value : "broke"))).toEqual(
      ended,
    );
    expect(await rowOf(job.id)).toEqual(row);

    const taken = await inStores(
      JobStore.use((store) => store.claim(claimOf(job.name, { now: Date.now() + 60_000 }))),
    );

    expect(Option.isNone(taken)).toBe(true);
  });
});

// Each role that a host may give the command.
it.each(["app", "owner"] as const)("runs as the %s role, with one command", async (role) => {
  const { job } = await failedJob();

  // A time that no app wrote, finer than a person sees.
  await withConnection(
    database.owner,
    (sql) => sql`UPDATE job_steps SET first_tried_at = first_tried_at + interval '7 microseconds'
                 WHERE job_id = ${job.id}`,
  );

  const lines = [job.id, "yes"];

  const { exitCode, stdout } = await operate(
    { args: ["run-job-again"], ask: async () => lines.shift() },
    operatorOn(database[role]),
  );

  expect({ exitCode, result: JSON.parse(stdout) }).toEqual({
    exitCode: 0,
    result: { ref: job.id.slice(0, 8), window: "kept" },
  });
  expect(await rowOf(job.id)).toEqual({ status: "waiting", held: false });
});
