import { Effect, Layer, ManagedRuntime, Option } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/postgres.ts";
import { type Claim, JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { oneStep, postgresClient } from "../../src/server/foundation/postgres.ts";
import { jobDatabaseContract } from "../contracts/job-database.ts";
import { decodeHoldRow, type HoldTools, jobHoldContract } from "../contracts/job-hold.ts";
import { jobRunAgainContract } from "../contracts/job-run-again.ts";
import {
  claimOf,
  held as taken,
  job as newJob,
  jobStoreContract,
  NOW,
  runWith,
} from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { postgresReportStore, REPORTS_TABLE } from "../support/postgres-reports.ts";
import { asSuperuser, createPostgres, duringTransaction } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

// One connection for all of them, because each new one costs time. It opens at the first statement.
const superuser = ManagedRuntime.make(
  Layer.unwrap(Effect.sync(() => Layer.orDie(postgresClient(database.superuser)))),
);

beforeAll(async () => {
  database = await createPostgres();
  await asSuperuser(database.owner, REPORTS_TABLE);
});

afterAll(async () => {
  await superuser.dispose();
  await database.dispose();
});

const client = () => Layer.orDie(postgresClient(database.app));

reportsContract(() =>
  Layer.merge(postgresJobStore, postgresReportStore).pipe(Layer.provide(client())),
);

const jobStore = () => postgresJobStore.pipe(Layer.provide(client()));

jobStoreContract(jobStore);

jobDatabaseContract(jobStore, {
  run: (statement) => superuser.runPromise(SqlClient.use((sql) => sql.unsafe(statement))),
  now: "now()",
  runner: "gen_random_uuid()",
});

const holdTools: HoldTools = {
  hold: (id) =>
    withConnection(database.app, (sql) =>
      Effect.asVoid(oneStep(sql, holdJob(sql, sql`SELECT ${id}::text`))),
    ),
  letGo: (id, now) =>
    withConnection(database.app, (sql) =>
      Effect.asVoid(oneStep(sql, releaseJob(sql, sql`SELECT ${id}::text`, now))),
    ),
  read: async (id) => {
    const [row] = await withConnection(
      database.app,
      (sql) => sql`SELECT status, held, tries,
          (extract(epoch FROM lease_until) * 1000)::float8 AS "leaseUntil",
          (extract(epoch FROM first_tried_at) * 1000)::float8 AS "firstTriedAt"
        FROM jobs JOIN job_steps ON job_id = id AND position = step WHERE id = ${id}`,
    );

    return decodeHoldRow(row);
  },
};

jobHoldContract(jobStore, holdTools);

jobRunAgainContract(jobStore, holdTools);

// Starts the claims one after another while another transaction holds `rows`, each when the one before it
// ended or waits for a lock. So the outcome never depends on who is faster.
const claimWhileHeld = (rows: string, claims: ReadonlyArray<Claim>) =>
  superuser
    .runPromise(
      SqlClient.use((sql) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql.unsafe(`${rows} FOR UPDATE`);

            const ended = new Set<Claim>();

            const waiting = sql`SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;

            const running = yield* Effect.forEach(claims, (claim, index) =>
              Effect.gen(function* () {
                const run = Effect.runPromise(
                  JobStore.use((store) => store.claim(claim)).pipe(
                    Effect.ensuring(Effect.sync(() => ended.add(claim))),
                    Effect.provide(jobStore()),
                  ),
                );

                while (ended.size + (yield* waiting).length <= index) {
                  yield* Effect.sleep("10 millis");
                }

                return run;
              }),
            );

            return { running, endedWhileHeld: ended.size };
          }),
        ),
      ),
    )
    .then(async ({ running, endedWhileHeld }) => ({
      endedWhileHeld,
      found: (await Promise.all(running)).map((held) => Option.getOrNull(held)?.id),
    }));

// Long after every other test, and a day apart, so that no job of another test still runs.
const twoJobs = async (day: number) => {
  const now = 2_000_000_000_000 + day * 86_400_000;
  const name = crypto.randomUUID();

  const job = (later: number) => ({
    id: newPublicId(),
    name,
    cause: String(later),
    input: "{}",
    steps: [{ name: "ask", timeoutMs: 1_000 }],
    now: now - 10 + later,
  });

  const [first, second] = [job(0), job(1)];

  await Effect.runPromise(
    JobStore.use((store) => store.add([first, second])).pipe(Effect.provide(jobStore())),
  );

  return {
    first,
    second,
    claim: (): Claim => ({ names: [name], fitsMs: 1_000, maxRunning: 1, now, anyDueBefore: 0 }),
  };
};

describe("two claims at once on Postgres", () => {
  it("count the free places one after the other", async () => {
    const { first, claim } = await twoJobs(0);

    // The first claim took its job by then, and cannot finish.
    const { found } = await claimWhileHeld(`SELECT 1 FROM job_steps WHERE job_id = '${first.id}'`, [
      claim(),
      claim(),
    ]);

    expect(found).toEqual([first.id, undefined]);
  });

  it("do not wait for a job that another transaction holds", async () => {
    const { first, second, claim } = await twoJobs(1);

    const { found, endedWhileHeld } = await claimWhileHeld(
      `SELECT 1 FROM jobs WHERE id = '${first.id}'`,
      [claim()],
    );

    expect({ found, endedWhileHeld }).toEqual({ found: [second.id], endedWhileHeld: 1 });
  });
});

describe("a let-go and a late answer at once on Postgres", () => {
  const inStore = runWith(jobStore);

  it.each(["the answer", "the let-go"])("both end when %s comes first", async (first) => {
    const name = crypto.randomUUID();
    const added = newJob(name);
    const later = NOW + 90_000;

    const silent = await inStore((store) =>
      Effect.andThen(store.add([added]), taken(store.claim(claimOf(name)))),
    );

    await withConnection(database.app, (sql) =>
      Effect.asVoid(oneStep(sql, holdJob(sql, sql`SELECT ${added.id}::text`))),
    );

    const answer = () =>
      inStore((store) => store.record(silent, { to: "next", output: '"made"' }, later));

    const letGo = () =>
      withConnection(database.app, (sql) =>
        Effect.as(oneStep(sql, releaseJob(sql, sql`SELECT ${added.id}::text`, later)), "let go"),
      );

    const isAnswerFirst = first === "the answer";

    // Both wait for the job, in this order.
    const ended = await duringTransaction<boolean | string>(
      database.superuser,
      (sql) => sql`SELECT 1 FROM jobs WHERE id = ${added.id} FOR UPDATE`,
      isAnswerFirst ? [answer, letGo] : [letGo, answer],
    );

    expect(ended.map((each) => (each.status === "fulfilled" ? each.value : "broke"))).toEqual(
      isAnswerFirst ? [true, "let go"] : ["let go", false],
    );

    const next = await inStore((store) => taken(store.claim(claimOf(name, { now: later }))));

    expect(next).toMatchObject({
      step: isAnswerFirst ? "save" : "ask",
      tries: 1,
      firstTriedAt: later,
    });
  });
});
