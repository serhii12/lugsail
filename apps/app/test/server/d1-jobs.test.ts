import { Effect, Layer, Option } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { againStatements, d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/d1.ts";
import type { AgainWindow } from "../../src/server/business/jobs/store.ts";
import { jobDatabaseContract } from "../contracts/job-database.ts";
import { decodeHoldRow, type HoldTools, jobHoldContract } from "../contracts/job-hold.ts";
import { jobRunAgainContract } from "../contracts/job-run-again.ts";
import { claimOf, held, job, jobStoreContract, NOW, runWith } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { d1ReportStore, REPORTS_TABLES } from "../support/d1-reports.ts";
import { createD1 } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
  await applyMigrations(database.db, [
    ...migrationFiles(),
    { name: "9001_reports.sql", sql: REPORTS_TABLES },
  ]);
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

reportsContract(() => Layer.merge(d1JobStore(database.db), d1ReportStore(database.db)));

jobStoreContract(() => d1JobStore(database.db));

jobDatabaseContract(() => d1JobStore(database.db), {
  run: async (statement) => (await database.db.prepare(statement).all()).results,
  now: "1",
  runner: "hex(randomblob(8))",
});

const jobWith = (id: string) => ({ find: "SELECT ?", values: [id] });

const inBatch = async (statements: ReadonlyArray<D1PreparedStatement>) => {
  await database.db.batch([...statements]);
};

const holdTools: HoldTools = {
  hold: (id) => inBatch(holdJob(database.db, jobWith(id))),
  letGo: (id, now) => inBatch(releaseJob(database.db, jobWith(id), now)),
  read: async (id) =>
    decodeHoldRow(
      await database.db
        .prepare(
          `SELECT status, held, lease_until AS leaseUntil, tries,
             first_tried_at AS firstTriedAt
           FROM jobs JOIN job_steps ON job_id = id AND position = step WHERE id = ?1`,
        )
        .bind(id)
        .first(),
    ),
};

jobHoldContract(() => d1JobStore(database.db), holdTools);

jobRunAgainContract(() => d1JobStore(database.db), holdTools);

describe("the two statements that run a job again, sent one by one", () => {
  const inStore = runWith(() => d1JobStore(database.db));

  const setup = async (window: AgainWindow) => {
    const name = crypto.randomUUID();
    const { id, ...added } = job(name);

    await inStore((store) =>
      Effect.gen(function* () {
        yield* store.add([{ id, ...added }]);
        const runner = yield* held(store.claim(claimOf(name)));

        yield* store.record(runner, { to: "failed", failure: "gone" }, NOW);
      }),
    );

    const seen = { id, step: "ask", firstTriedAt: NOW, failedAt: NOW, window };

    return {
      id,
      seen,
      statements: (other = window) => againStatements(database.db, { ...seen, window: other }, NOW),
      read: () => holdTools.read(id),
      claimed: async () =>
        Option.isSome(await inStore((store) => store.claim(claimOf(name, { now: NOW + 1 })))),
    };
  };

  it.each<AgainWindow>(["kept", "new"])(
    "leave a failed job that nobody takes after the first alone, window %s",
    async (window) => {
      const { id, seen, statements, read, claimed } = await setup(window);

      await statements()[0].run();
      expect(await read()).toMatchObject({ status: "failed", tries: 0 });
      expect(await claimed()).toBe(false);

      // A person looks once more, and says yes.
      const looked = Option.getOrThrow(await inStore((store) => store.look(id)));

      expect(looked.firstTriedAt).toBe(window === "kept" ? NOW : null);
      expect(
        await inStore((store) =>
          store.runAgain({ ...seen, firstTriedAt: looked.firstTriedAt }, NOW),
        ),
      ).toBe(true);
      expect(await claimed()).toBe(true);
    },
  );

  it.each<AgainWindow>(["kept", "new"])(
    "start nothing with the second alone, window %s",
    async (window) => {
      const { statements, read } = await setup(window);
      const before = await read();

      await statements()[1].run();
      expect(await read()).toEqual(before);
    },
  );

  it("start only the window that was reset last, when two people act at once", async () => {
    const { statements, read, claimed } = await setup("kept");
    const [kept, fresh] = [statements("kept"), statements("new")];

    await kept[0].run();
    await fresh[0].run();
    await kept[1].run();
    expect(await read()).toMatchObject({ status: "failed", firstTriedAt: null });

    await fresh[1].run();
    expect(await read()).toMatchObject({ status: "waiting", firstTriedAt: null });
    expect(await claimed()).toBe(true);
  });

  it("start nothing with the second one of a person who saw an earlier failure", async () => {
    const { seen, statements, read } = await setup("kept");
    const earlier = againStatements(database.db, { ...seen, failedAt: NOW - 1 }, NOW);

    await statements()[0].run();
    await earlier[1].run();
    expect(await read()).toMatchObject({ status: "failed" });
  });

  it("start nothing when a refund comes between them", async () => {
    const { id, statements, read, claimed } = await setup("new");
    const [reset, move] = statements();

    await reset.run();
    await holdTools.hold(id, NOW);
    await move.run();
    expect(await read()).toMatchObject({ status: "failed", held: true });
    expect(await claimed()).toBe(false);
  });
});
