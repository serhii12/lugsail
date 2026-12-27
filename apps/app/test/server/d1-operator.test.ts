import { Effect, Exit, Layer, Option } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { liveServices, operatorStores } from "../../database/d1/cloudflare/composition.ts";
import { operatorOn, overRest } from "../../database/d1/cloudflare/operator.ts";
import { operate } from "../../hosting/operator.ts";
import { SessionStore, type SessionStoreContract } from "../../src/server/business/auth/auth.ts";
import {
  d1SessionOperator,
  d1SessionStore,
} from "../../src/server/business/auth/internal/stores/d1.ts";
import { d1JobOperator, d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { JobStore, type JobStoreContract } from "../../src/server/business/jobs/store.ts";
import { d1OrderStore } from "../../src/server/business/orders/internal/stores/d1.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";
import { jobRunAgainContract } from "../contracts/job-run-again.ts";
import { claimOf, job } from "../contracts/job-store.ts";
import { moveTo, newOrder } from "../contracts/order-database.ts";
import { sessionStoreContract } from "../contracts/session-store.ts";
import { signOutEveryoneContract } from "../contracts/sign-out-everyone.ts";
import { type CloudflareApi, type Served, startCloudflareApi } from "../support/cloudflare-api.ts";
import { ID } from "../support/d1-deploy.ts";
import { failedJobsOn, holdToolsOn } from "../support/d1-failed-jobs.ts";
import { type D1Rest, serveD1 } from "../support/d1-rest.ts";
import { createD1 } from "../support/d1.ts";
import { userNamed } from "../support/people.ts";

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

    rest.before(MOVE, async () => {
      await holdTools.hold(id, Date.now());

      return undefined;
    });
    expect(await runAgain(id)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("This job is on hold"),
    });
    expect(writes()).toEqual([RESET, MOVE]);
    expect(await holdTools.read(id)).toMatchObject({ status: "failed", held: true });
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

  // As a release from before 0009 leaves it. The trigger refuses the second statement.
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
      stderr: expect.stringContaining("It did not finish."),
    });
    expect(writes()).toEqual([RESET, MOVE]);
    expect(await holdTools.read(added.id)).toMatchObject({ status: "failed" });
    expect(await canBeTaken(added)).toBe(false);
  });
});

const rows = async (sql: string, ...values: ReadonlyArray<string | number>) =>
  (
    await db()
      .prepare(sql)
      .bind(...values)
      .all()
  ).results;

const signOut = (env = api.env) =>
  operate({ args: ["sign-out-everyone", "--yes"], ask: async () => "yes" }, operatorOn(ID, env));

describe("a sign-out that does not finish", () => {
  const failed = {
    exitCode: 1,
    stdout: "",
    stderr: expect.stringMatching(/^It did not finish\..*\n$/u),
  };

  it.each<[string, Served]>([
    ["an outage", { status: 503 }],
    ["no count of the rows", { status: 200, result: [{ success: true, results: [], meta: {} }] }],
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

// What D1 does with the text that REST sends for a number.
describe("a number over REST", () => {
  it("is text until SQL casts it", async () => {
    expect(
      await rows("SELECT typeof(?1) AS plain, typeof(CAST(?1 AS INTEGER)) AS cast_", 5),
    ).toEqual([{ plain: "text", cast_: "integer" }]);
  });

  it("is refused by a STRICT table when it is no time and not cast", async () => {
    const { id } = await failedJob();

    const write = (value: string) =>
      rows(`UPDATE job_steps SET tries = 0, first_tried_at = ${value} WHERE job_id = ?2`, "", id);

    await expect(write("?1")).rejects.toThrow("Cloudflare answered HTTP 400.");
    expect(await write("CAST(nullif(?1, '') AS INTEGER)")).toEqual([]);
  });
});

describe("every other method of a store", () => {
  type Others<Store, Mine extends keyof Store> = Readonly<
    Record<Exclude<keyof Store, Mine>, (store: Store) => Effect.Effect<unknown>>
  >;

  const session = { idHash: "x", userId: userNamed("ana"), createdAt: 1, lastSeenAt: 1 };
  const browser = { sessionHash: null, idHashes: [] };

  // A new method does not compile until it is here.
  const ofSessions: Others<SessionStoreContract, "removeSome" | "removeAttempts"> = {
    saveAttempt: (store) =>
      store.saveAttempt(
        { state: "x", nonce: "x", codeVerifier: "x", returnTo: "/", expiresAt: 1 },
        1,
      ),
    takeAttempt: (store) => store.takeAttempt("x"),
    purgeAttempts: (store) => store.purgeAttempts(1),
    insert: (store) => store.insert(session, browser),
    find: (store) => store.find("x"),
    touch: (store) => store.touch("x", 1),
    removeAll: (store) => store.removeAll(browser),
    removeAllOf: (store) => store.removeAllOf(userNamed("ana")),
    removeUnused: (store) => store.removeUnused("x", 1),
    purgeSessions: (store) => store.purgeSessions(1, 1),
  };

  const id = newPublicId();

  const ofJobs: Others<JobStoreContract, "look" | "runAgain"> = {
    add: (store) => store.add([job("x")]),
    find: (store) => store.find(id),
    claim: (store) => store.claim(claimOf("x")),
    record: (store) =>
      store.record(
        {
          id,
          runner: "x",
          step: "x",
          name: "x",
          input: "{}",
          timeoutMs: 1,
          isLast: true,
          tries: 1,
          firstTriedAt: 1,
          made: new Map(),
        },
        { to: "done" },
        1,
      ),
    purge: (store) => store.purge(1),
  };

  type Use = Effect.Effect<unknown, never, SessionStore | JobStore>;

  const methods: ReadonlyArray<readonly [string, Use]> = [
    ...Object.entries(ofSessions).map(([name, use]) => [name, SessionStore.use(use)] as const),
    ...Object.entries(ofJobs).map(([name, use]) => [name, JobStore.use(use)] as const),
  ];

  it.each(methods)("sends nothing over REST: %s", async (_name, use) => {
    const ended = await Effect.runPromiseExit(Effect.provide(use, operatorStores(db())));

    expect(Exit.isFailure(ended)).toBe(true);
    expect(rest.sent()).toEqual([]);
  });

  it("asks for a real binding, so that its batch is one transaction", () => {
    // @ts-expect-error REST has no batch.
    expect(d1JobStore(db())).toBeDefined();
    // @ts-expect-error REST has no batch.
    expect(d1SessionStore(db())).toBeDefined();
  });
});
