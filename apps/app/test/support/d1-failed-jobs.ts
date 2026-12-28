import { Effect, Option } from "effect";

import { againStatements, d1JobStore } from "../../src/server/business/jobs/internal/stores/d1.ts";
import type { FailedJob } from "../../src/server/business/jobs/operator.ts";
import { holdJob, releaseJob } from "../../src/server/business/jobs/start/d1.ts";
import { decodeHoldRow, type HoldTools } from "../contracts/job-hold.ts";
import { claimOf, held, job, runWith } from "../contracts/job-store.ts";

// `db` is read late, because a real database is opened in beforeAll.
type Db = () => D1Database;

const jobWith = (id: string) => ({ find: "SELECT ?", values: [id] });

export const holdToolsOn = (db: Db): HoldTools => ({
  hold: async (id) => {
    await db().batch([...holdJob(db(), jobWith(id))]);
  },
  letGo: async (id, now) => {
    await db().batch([...releaseJob(db(), jobWith(id), now)]);
  },
  read: async (id) =>
    decodeHoldRow(
      await db()
        .prepare(
          `SELECT status, held, lease_until AS leaseUntil, tries,
             first_tried_at AS firstTriedAt
           FROM jobs JOIN job_steps ON job_id = id AND position = step WHERE id = ?1`,
        )
        .bind(id)
        .first(),
    ),
});

// The first statement of a rerun, when the second one never came.
export const resetStepOn =
  (db: Db) =>
  async (seen: FailedJob): Promise<void> => {
    await againStatements(db(), seen, Date.now())[0].all();
  };

export const failedJobsOn = (db: Db) => {
  const inStore = runWith(() => d1JobStore(db()));

  // Takes the job once, and fails for good.
  const fail = ({ name }: ReturnType<typeof job>): Promise<void> =>
    inStore((store) =>
      Effect.gen(function* () {
        const runner = yield* held(store.claim(claimOf(name, { now: Date.now() })));

        yield* store.record(runner, { to: "failed", failure: "gone" }, Date.now());
      }),
    );

  // Whether a runner takes it a second from now.
  const canBeTaken = async ({ name }: ReturnType<typeof job>): Promise<boolean> =>
    Option.isSome(
      await inStore((store) => store.claim(claimOf(name, { now: Date.now() + 1_000 }))),
    );

  const failedJob = async () => {
    const added = job(crypto.randomUUID(), { now: Date.now() });

    await inStore((store) => store.add([added]));
    await fail(added);

    return { id: added.id, isTaken: () => canBeTaken(added) };
  };

  return { fail, canBeTaken, failedJob };
};
