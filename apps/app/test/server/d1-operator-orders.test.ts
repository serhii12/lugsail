import { Effect, Option } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { operatorOn } from "../../database/d1/cloudflare/operator.ts";
import { operate } from "../../hosting/operator.ts";
import { d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { claimOf } from "../contracts/job-store.ts";
import { newOrder } from "../contracts/order-database.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { ID } from "../support/d1-deploy.ts";
import { type D1Rest, serveD1 } from "../support/d1-rest.ts";
import { createD1 } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;
let api: CloudflareApi;
let rest: D1Rest;

beforeAll(async () => {
  database = await createD1();
  api = await startCloudflareApi();
  rest = serveD1(api, ID, () => database.db);
}, 30_000);

afterAll(async () => {
  await api.stop();
  await database.dispose();
});

beforeEach(() => {
  rest.forget();
});

const orderWithSession = async () => {
  const order = newOrder();

  await OrderStore.use((store) =>
    Effect.andThen(store.open(order, Date.now()), store.attach(order.id, `cs_${order.id}`)),
  ).pipe(Effect.provide(d1OrderStore(database.db)), Effect.runPromise);

  return order.id;
};

const syncOrder = (id: string) =>
  operate({ args: ["sync-order", "--yes"], ask: async () => id }, operatorOn(ID, api.env));

const STILL_THERE = {
  exitCode: 1,
  stdout: "",
  stderr: expect.stringContaining("still waits or runs"),
};

const ADD = "INSERT INTO jobs";
const COMPLETE = "INSERT INTO job_steps";

const jobsOf = async (id: string) => {
  const { results } = await database.db
    .prepare(
      `SELECT status, (SELECT count(*) FROM job_steps WHERE job_id = jobs.id) AS steps
       FROM jobs WHERE name = 'sync_stripe' AND instr(cause, ?1) > 0 ORDER BY status`,
    )
    .bind(id)
    .all();

  return results;
};

const claimSync = () =>
  JobStore.use((store) => store.claim(claimOf("sync_stripe", { now: Date.now() + 1_000 }))).pipe(
    Effect.map(Option.getOrNull),
    Effect.provide(d1JobStore(database.db)),
    Effect.runPromise,
  );

const halfAdded = async (given?: string) => {
  const id = given ?? (await orderWithSession());

  rest.before(COMPLETE, async () => ({ status: 503 }));
  expect(await syncOrder(id)).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: expect.stringMatching(/^It did not finish\..*\n$/u),
  });
  expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 0 }]);

  return id;
};

describe("the two requests that add the job of an order", () => {
  beforeEach(async () => {
    await database.db.prepare("DELETE FROM jobs WHERE name = 'sync_stripe'").run();
  });

  it("go out one after the other, and a runner takes the job once", async () => {
    const id = await orderWithSession();

    expect(await syncOrder(id)).toMatchObject({ exitCode: 0 });
    expect(rest.sent().filter(({ sql }) => !sql.startsWith("SELECT"))).toMatchObject([
      { sql: expect.stringContaining(ADD) },
      { sql: expect.stringContaining(COMPLETE) },
    ]);
    expect(await syncOrder(id)).toEqual(STILL_THERE);
    expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 1 }]);
    expect(await claimSync()).toMatchObject({
      step: "ask_stripe",
      input: JSON.stringify({ kind: "checkout-session", id: `cs_${id}` }),
    });
    expect(await syncOrder(id)).toEqual(STILL_THERE);
    expect(await jobsOf(id)).toEqual([{ status: "running", steps: 1 }]);
  });

  it("leave a job that nobody takes when the second never arrives, and the next run ends it", async () => {
    const id = await halfAdded();

    expect(await claimSync()).toBeNull();

    expect(await syncOrder(id)).toMatchObject({ exitCode: 0 });
    expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 1 }]);
    expect(await claimSync()).not.toBeNull();
  });

  // One sorts before the order and one after it, so that each end of the series is held.
  it("leave the half-added jobs of the orders around it as they were", async () => {
    const made = [await orderWithSession(), await orderWithSession(), await orderWithSession()];
    const [low = "", id = "", high = ""] = made.toSorted();

    await halfAdded(low);
    await halfAdded(high);

    expect(await syncOrder(id)).toMatchObject({ exitCode: 0 });
    expect(await jobsOf(low)).toEqual([{ status: "waiting", steps: 0 }]);
    expect(await jobsOf(high)).toEqual([{ status: "waiting", steps: 0 }]);
    expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 1 }]);
    expect(await claimSync()).toMatchObject({
      input: JSON.stringify({ kind: "checkout-session", id: `cs_${id}` }),
    });
    expect(await claimSync()).toBeNull();
  });

  it("give no step to a job of another name with a cause of the same series", async () => {
    const id = await orderWithSession();
    const other = newPublicId();

    await database.db
      .prepare(
        `INSERT INTO jobs (id, name, cause, input, run_after, created_at)
         VALUES (?1, 'another_job', ?2, '{}', 0, 0)`,
      )
      .bind(other, `operator/cs_${id}/by-hand`)
      .run();

    expect(await syncOrder(id)).toMatchObject({ exitCode: 0 });
    expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 1 }]);
    expect(
      await database.db
        .prepare("SELECT count(*) AS steps FROM job_steps WHERE job_id = ?1")
        .bind(other)
        .first(),
    ).toEqual({ steps: 0 });
    await database.db.prepare("DELETE FROM jobs WHERE id = ?1").bind(other).run();
  });

  it("give no step to a half-added job that a person ended by hand", async () => {
    const id = await halfAdded();
    const where = "WHERE name = 'sync_stripe' AND instr(cause, ?1) > 0";

    await database.db.batch([
      database.db
        .prepare(`UPDATE jobs SET status = 'running', runner = 'x', lease_until = 1 ${where}`)
        .bind(id),
      database.db
        .prepare(
          `UPDATE jobs SET status = 'failed', runner = NULL, lease_until = NULL,
             failure = 'by-hand', finished_at = 1 ${where}`,
        )
        .bind(id),
    ]);

    expect(await syncOrder(id)).toMatchObject({ exitCode: 0 });
    expect(await jobsOf(id)).toEqual([
      { status: "failed", steps: 0 },
      { status: "waiting", steps: 1 },
    ]);
  });

  it("add one job when another command comes between them", async () => {
    const id = await orderWithSession();
    const codes: number[] = [];

    rest.before(COMPLETE, async () => {
      codes.push((await syncOrder(id)).exitCode);

      return undefined;
    });

    codes.push((await syncOrder(id)).exitCode);
    expect(codes).toEqual([0, 1]);
    expect(await jobsOf(id)).toEqual([{ status: "waiting", steps: 1 }]);
  });

  it("are never sent for an order with no Checkout session", async () => {
    const order = newOrder();

    await OrderStore.use((store) => store.open(order, Date.now())).pipe(
      Effect.provide(d1OrderStore(database.db)),
      Effect.runPromise,
    );
    expect(await syncOrder(order.id)).toMatchObject({ exitCode: 1, stdout: "" });
    expect(rest.sent().filter(({ sql }) => !sql.startsWith("SELECT"))).toEqual([]);
  });
});
