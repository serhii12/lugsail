import { Effect, Layer, Option } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { operatorOn, overRest } from "../../database/d1/cloudflare/operator.ts";
import { operate } from "../../hosting/operator.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import {
  d1SessionOperator,
  d1SessionStore,
} from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1JobOperator, d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { jobRunHalfwayContract } from "../contracts/d1-job-run-halfway.ts";
import { jobRunAgainContract } from "../contracts/job-run-again.ts";
import { job } from "../contracts/job-store.ts";
import { moveTo, newOrder } from "../contracts/order-database.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";
import { signOutEveryoneContract } from "../contracts/sign-out-everyone.ts";
import { type CloudflareApi, type Served, startCloudflareApi } from "../support/cloudflare-api.ts";
import { ID } from "../support/d1-deploy.ts";
import { failedJobsOn, holdToolsOn, resetStepOn } from "../support/d1-failed-jobs.ts";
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

const db = () => overRest(ID, api.env);

// The binding, with the methods of the command over REST.
const sessions = () =>
  Layer.effect(SessionStore)(
    Effect.gen(function* () {
      const { removeSome, removeAttempts } = yield* Effect.provide(
        SessionStore,
        d1SessionOperator(db()),
      );

      return { ...(yield* SessionStore), removeSome, removeAttempts };
    }),
  ).pipe(Layer.provide(d1SessionStore(database.db)));

const jobs = () =>
  Layer.effect(JobStore)(
    Effect.gen(function* () {
      const { look, runAgain } = yield* Effect.provide(JobStore, d1JobOperator(db()));

      return { ...(yield* JobStore), look, runAgain };
    }),
  ).pipe(Layer.provide(d1JobStore(database.db)));

const holdTools = holdToolsOn(() => database.db);

const { fail, canBeTaken, failedJob } = failedJobsOn(() => database.db);

describe("over REST", () => {
  sessionStoreContract(sessions);

  jobRunAgainContract(jobs, holdTools);

  jobRunHalfwayContract(
    jobs,
    holdTools,
    resetStepOn(() => database.db),
  );

  signOutEveryoneContract(() => ({
    services: () => liveServices({ DB: database.db }),
    run: async (statement) => (await database.db.prepare(statement).all()).results,
    now: "unixepoch() * 1000",
    onDatabase: operatorOn(ID, api.env),
  }));
});

const runAgain = (id: PublicId) =>
  operate({ args: ["run-job-again", "--yes"], ask: async () => id }, operatorOn(ID, api.env));

const RESET = "UPDATE job_steps";
const MOVE = "UPDATE jobs";

const writes = () =>
  rest.sent().flatMap(({ sql }) => [RESET, MOVE].filter((start) => sql.startsWith(start)));

describe("the two requests that run a job again", () => {
  it("go out one after the other", async () => {
    const { id, isTaken } = await failedJob();

    expect(await runAgain(id)).toMatchObject({ exitCode: 0 });
    expect(writes()).toEqual([RESET, MOVE]);
    expect(await isTaken()).toBe(true);
  });

  it("leave a failed job that nobody takes when the second never arrives", async () => {
    const { id, isTaken } = await failedJob();

    rest.before(MOVE, async () => ({ status: 503 }));
    expect(await runAgain(id)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringMatching(/^It did not finish\..*\n$/u),
    });
    expect(writes()).toEqual([RESET, MOVE]);
    expect(await holdTools.read(id)).toMatchObject({ status: "failed", tries: 0 });
    expect(await isTaken()).toBe(false);

    expect(await runAgain(id)).toMatchObject({ exitCode: 0 });
    expect(await isTaken()).toBe(true);
  });

  it("start nothing when a refund comes between them", async () => {
    const { id, isTaken } = await failedJob();
    const { firstTriedAt } = await holdTools.read(id);

    rest.before(MOVE, async () => {
      await holdTools.hold(id, Date.now());

      return undefined;
    });
    expect(await runAgain(id)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr:
        "This command did not queue the job. This job is on hold, because its order is refunded or in dispute. Do not work around it.\n",
    });
    expect(writes()).toEqual([RESET, MOVE]);
    // Only the tries of the step are gone.
    expect(await holdTools.read(id)).toEqual({
      status: "failed",
      held: true,
      leaseUntil: null,
      tries: 0,
      firstTriedAt,
    });
    expect(await isTaken()).toBe(false);
  });

  it("stop after the first when it changed nothing", async () => {
    const { id, isTaken } = await failedJob();

    rest.before(RESET, async () => {
      await holdTools.hold(id, Date.now());

      return undefined;
    });
    expect(await runAgain(id)).toMatchObject({ exitCode: 1, stdout: "" });
    expect(writes()).toEqual([RESET]);
    expect(await holdTools.read(id)).toMatchObject({ status: "failed", held: true, tries: 1 });
    expect(await isTaken()).toBe(false);
  });

  // As a release from before 0009 leaves it.
  it("start nothing when the order is refunded and the job lost its hold", async () => {
    const order = newOrder();
    const added = job(crypto.randomUUID(), { now: Date.now() });

    const move = (status: "paid" | "refunded") =>
      OrderStore.use((store) =>
        Effect.gen(function* () {
          const saved = Option.getOrThrow(yield* store.find(order.id));
          const next = { ...moveTo(status), job: status === "paid" ? added : null };

          yield* store.move(saved, next, Date.now());
        }),
      ).pipe(Effect.provide(d1OrderStore(database.db)), Effect.runPromise);

    await OrderStore.use((store) =>
      Effect.andThen(store.open(order, Date.now()), store.attach(order.id, `cs_${order.id}`)),
    ).pipe(Effect.provide(d1OrderStore(database.db)), Effect.runPromise);
    await move("paid");
    await fail(added);
    await move("refunded");
    await database.db.prepare("UPDATE jobs SET held = 0 WHERE id = ?1").bind(added.id).run();

    expect(await runAgain(added.id)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringMatching(
        /^This command did not queue the job\..*its order is not paid/u,
      ),
    });
    expect(writes()).toEqual([RESET, MOVE]);
    expect(await holdTools.read(added.id)).toMatchObject({ status: "failed", tries: 0 });
    expect(await canBeTaken(added)).toBe(false);
  });
});

const signOut = (env = api.env) =>
  operate({ args: ["sign-out-everyone", "--yes"], ask: async () => "yes" }, operatorOn(ID, env));

// The docs of Cloudflare call this number optional and rough.
it.each([{ changes: 0 }, { changes: 999 }, { changes: 9_999 }, {}])(
  "ends every session when Cloudflare says %j about the rows that changed",
  async (meta) => {
    await database.db.batch([
      database.db.prepare("DELETE FROM sessions"),
      database.db.prepare(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1003)
         INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
         SELECT 'rough-' || i, 'user-' || i, 1, 1 FROM n`,
      ),
      database.db.prepare(
        `INSERT INTO login_attempts (state, nonce, code_verifier, return_to, expires_at)
         VALUES ('rough', 'x', 'x', '/', 1)`,
      ),
    ]);
    rest.claim(meta);

    expect(await signOut()).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining('"sessions":1003,"signIns":1'),
    });
    expect(await database.db.prepare("SELECT count(*) AS n FROM sessions").first("n")).toBe(0);
  },
);

it("starts a job again when Cloudflare says that nothing changed", async () => {
  const { id, isTaken } = await failedJob();

  rest.claim({ changes: 0 });
  expect(await runAgain(id)).toMatchObject({ exitCode: 0 });
  expect(await isTaken()).toBe(true);
});

it("keeps the account ID in its own part of the address", async () => {
  const account = `${api.env["CLOUDFLARE_ACCOUNT_ID"]}/x`;

  expect(await signOut({ ...api.env, CLOUDFLARE_ACCOUNT_ID: account })).toMatchObject({
    exitCode: 1,
  });
  expect(api.asked().at(-1)).toBe(`%2Fx/d1/database/${ID}/query`);
});

describe("a sign-out that does not finish", () => {
  const failed = {
    exitCode: 1,
    stdout: "",
    stderr: expect.stringMatching(/^It did not finish\..*\n$/u),
  };

  it.each<[string, Served]>([
    ["an outage", { status: 503 }],
    ["no list of rows", { status: 200, result: [{ success: true, meta: { changes: 0 } }] }],
    [
      "a statement that failed",
      { status: 200, result: [{ success: false, results: [], meta: { changes: 1 } }] },
    ],
  ])("is never called done after %s", async (_name, answer) => {
    rest.before("DELETE FROM sessions", async () => answer);
    expect(await signOut()).toEqual(failed);
    expect(rest.sent()).toHaveLength(2);
    expect(await signOut()).toMatchObject({ exitCode: 0 });
  });

  it("is never called done when nobody answers", async () => {
    const nobody = "http://127.0.0.1:1";

    expect(await signOut({ ...api.env, CLOUDFLARE_API_BASE_URL: nobody })).toEqual(failed);
    expect(rest.sent()).toEqual([]);
  });
});
