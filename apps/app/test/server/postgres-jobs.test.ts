import { Effect, Layer, ManagedRuntime, Option } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import { type Claim, JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { jobStoreContract } from "../contracts/job-store.ts";
import { reportsContract } from "../contracts/reports.ts";
import { postgresReportStore, REPORTS_TABLE } from "../support/postgres-reports.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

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

jobStoreContract(() => postgresJobStore.pipe(Layer.provide(client())), {
  run: (statement) => superuser.runPromise(SqlClient.use((sql) => sql.unsafe(statement))),
  now: "now()",
  runner: "gen_random_uuid()",
});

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
                    Effect.provide(postgresJobStore.pipe(Layer.provide(client()))),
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

describe("two claims at once on Postgres", () => {
  // Long after every other test, so that no job of them still runs.
  const now = 2_000_000_000_000;

  const twoJobs = async () => {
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
      JobStore.use((store) => store.add([first, second])).pipe(
        Effect.provide(postgresJobStore.pipe(Layer.provide(client()))),
      ),
    );

    return {
      first,
      second,
      claim: (): Claim => ({ names: [name], fitsMs: 1_000, maxRunning: 1, now, anyDueBefore: 0 }),
    };
  };

  it("count the free places one after the other", async () => {
    const { first, claim } = await twoJobs();

    // The first claim took its job by then, and cannot finish.
    const { found } = await claimWhileHeld(`SELECT 1 FROM job_steps WHERE job_id = '${first.id}'`, [
      claim(),
      claim(),
    ]);

    expect(found).toEqual([first.id, undefined]);
  });
});
