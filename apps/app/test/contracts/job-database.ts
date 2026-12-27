import { Effect, Exit, type Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { JOB_MOVES, JobStatus } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { claimOf, held, job, NOW, runWith } from "./job-store.ts";

// A way past the store, to see what the database itself refuses and keeps.
export interface PlainSql {
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // How this database writes a time and a runner.
  readonly now: string;
  readonly runner: string;
}

// With the values that go with each status, so that only the status itself can be wrong.
const valuesFor = (status: JobStatus, { now, runner }: PlainSql): string => {
  const isEnded = status === "done" || status === "failed";

  return [
    ...(status === "running" ? [runner, now] : ["NULL", "NULL"]),
    status === "failed" ? "'x'" : "NULL",
    isEnded ? now : "NULL",
  ].join(", ");
};

const takesNew = (plain: PlainSql, status: JobStatus): Promise<boolean> =>
  plain
    .run(
      `INSERT INTO jobs (id, name, cause, input, run_after, created_at, status,
         runner, lease_until, failure, finished_at)
       VALUES ('${newPublicId()}', 'plain', '${status}', '{}', ${plain.now}, ${plain.now},
         '${status}', ${valuesFor(status, plain)})`,
    )
    .then(
      () => true,
      () => false,
    );

export const jobDatabaseContract = (services: () => Layer.Layer<JobStore>, plain: PlainSql) =>
  describe("the database of the jobs", () => {
    const run = runWith(services);

    it("leaves nothing of the input or the outputs in the database at the end", async () => {
      const name = crypto.randomUUID();
      const { id, ...added } = job(name, { input: '{"topic":"Marked"}' });

      await run((store) =>
        Effect.gen(function* () {
          yield* store.add([{ id, ...added }]);
          const first = yield* held(store.claim(claimOf(name)));

          yield* store.record(first, { to: "next", output: '"Marked"' }, NOW);
          const last = yield* held(store.claim(claimOf(name)));

          yield* store.record(last, { to: "done" }, NOW);
        }),
      );

      const kept = [
        await plain.run(`SELECT * FROM jobs WHERE id = '${id}'`),
        await plain.run(`SELECT * FROM job_steps WHERE job_id = '${id}'`),
      ];

      expect(kept.map((rows) => rows.length)).toEqual([1, 2]);
      expect(JSON.stringify(kept)).not.toContain("Marked");
    });

    it("has a database that takes a new job only as waiting", async () => {
      const allowed = await Effect.runPromise(
        Effect.filter(JobStatus.literals, (status) =>
          Effect.promise(() => takesNew(plain, status)),
        ),
      );

      expect(allowed).toEqual(["waiting"]);
    });

    it.each([
      ["takes the hold off in the same statement", "(1 = 0)"],
      ["keeps the hold", "held"],
    ])("has a database that starts no failed job on hold, when a change %s", async (_case, to) => {
      const { id, ...added } = job(crypto.randomUUID());

      const start = (heldAfter: string) =>
        plain.run(`UPDATE jobs SET status = 'waiting', failure = NULL, finished_at = NULL,
          held = ${heldAfter} WHERE id = '${id}'`);

      await run((store) => store.add([{ id, ...added }]));

      const end = (status: JobStatus) =>
        plain.run(`UPDATE jobs SET status = '${status}',
          (runner, lease_until, failure, finished_at) = (${valuesFor(status, plain)})
          WHERE id = '${id}'`);

      await end("running");
      await end("failed");

      await plain.run(`UPDATE jobs SET held = (1 = 1) WHERE id = '${id}'`);
      await expect(start(to)).rejects.toThrow(/./u);
      expect(await plain.run(`SELECT status FROM jobs WHERE id = '${id}' AND held`)).toEqual([
        { status: "failed" },
      ]);

      await plain.run(`UPDATE jobs SET held = (1 = 0) WHERE id = '${id}'`);
      await expect(start("(1 = 1)")).rejects.toThrow(/./u);
      await start("held");
      expect(await plain.run(`SELECT status FROM jobs WHERE id = '${id}'`)).toEqual([
        { status: "waiting" },
      ]);
    });

    it("has a database that refuses every other move", async () => {
      const statuses = JobStatus.literals;

      // The shortest way to each status.
      const ways: Record<JobStatus, ReadonlyArray<JobStatus>> = {
        waiting: [],
        running: ["running"],
        done: ["running", "done"],
        failed: ["running", "failed"],
      };

      const isAllowed = (from: JobStatus, to: JobStatus) =>
        Effect.gen(function* () {
          const added = job(crypto.randomUUID());

          const move = (status: JobStatus) =>
            Effect.tryPromise(() =>
              plain.run(
                `UPDATE jobs SET status = '${status}', (runner, lease_until, failure, finished_at)
                   = (${valuesFor(status, plain)}) WHERE id = '${added.id}'`,
              ),
            );

          yield* JobStore.use((store) => store.add([added]));
          yield* Effect.forEach(ways[from], move);

          return Exit.isSuccess(yield* Effect.exit(move(to)));
        });

      // One after another, because not every local database can answer several failures at once.
      const allowed = await Effect.runPromise(
        Effect.forEach(statuses, (from) =>
          Effect.map(
            Effect.filter(statuses, (to) => isAllowed(from, to)),
            (to) => [from, to] as const,
          ),
        ).pipe(Effect.provide(services())),
      );

      expect(Object.fromEntries(allowed)).toEqual(
        Object.fromEntries(
          statuses.map((from) => [from, statuses.filter((to) => JOB_MOVES[from].includes(to))]),
        ),
      );
    });
  });
