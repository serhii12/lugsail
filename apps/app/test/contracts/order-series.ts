import type { Effect } from "effect";
import { expect, it } from "vite-plus/test";

import type { NewJob } from "../../src/server/business/jobs/jobs.ts";
import type { JobStoreContract } from "../../src/server/business/jobs/store.ts";
import { jobs as orderJobs } from "../../src/server/business/orders/orders.ts";
import type { OrderStoreContract } from "../../src/server/business/orders/store.ts";
import { claimOf, held } from "./job-store.ts";
import { newJob, NOW } from "./order-database.ts";

// No run of another test in the same database takes a job from then.
const FAR_AWAY = Date.UTC(2100, 0, 1);

const jobIn = (series: string, name: string) => ({
  ...newJob(),
  name,
  cause: `${series}/${crypto.randomUUID()}`,
});

export const orderSeriesContract = (
  run: <A, E>(use: (store: OrderStoreContract) => Effect.Effect<A, E>) => Promise<A>,
  started: (jobs: ReadonlyArray<NewJob>) => Promise<ReadonlyArray<NewJob>>,
  inJobs: <A>(use: (store: JobStoreContract) => Effect.Effect<A>) => Promise<A>,
) => {
  it("starts one job of a series, also when eight calls add one at once", async () => {
    const [series, other] = [crypto.randomUUID(), crypto.randomUUID()];

    const jobs = Array.from({ length: 8 }, (_value, index) => ({
      ...newJob(),
      cause: `${series}/${index}`,
      again: { series, atMost: 3 },
    }));

    const late = { ...newJob(), cause: `${series}/late`, again: { series, atMost: 3 } };
    const apart = { ...newJob(), cause: `${other}/1`, again: { series: other, atMost: 3 } };

    await Promise.all(jobs.map((job) => run((store) => store.startJobs([job]))));
    await run((store) => store.startJobs([late, apart]));
    expect(await started(jobs)).toHaveLength(1);
    expect(await started([late, apart])).toEqual([apart]);
  });
  const startAlone = (job: NewJob, series: string) => run((store) => store.startAlone(job, series));

  const take = ({ name }: NewJob) =>
    inJobs((store) => held(store.claim(claimOf(name, { now: NOW }))));

  it("starts a job alone next to a job of another series", async () => {
    const [name, one, two] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const [first, second, late] = [jobIn(one, name), jobIn(two, name), jobIn(one, name)];

    expect(await startAlone(first, one)).toBe(true);
    expect(await startAlone(second, two)).toBe(true);
    expect(await startAlone(late, one)).toBe(false);
    expect(await started([first, second, late])).toEqual([first, second]);
  });

  it("starts a sync alone next to one that a webhook started for the same session", async () => {
    const session = `cs_${crypto.randomUUID()}`;
    const series = `operator/${session}`;
    const { name } = orderJobs.syncStripe;
    const heard = { ...jobIn(session, name), now: FAR_AWAY };
    const asked = { ...jobIn(series, name), now: FAR_AWAY };

    await run((store) => store.startJobs([heard]));
    expect(await startAlone(asked, series)).toBe(true);
    expect(await started([heard, asked])).toEqual([heard, asked]);
  });

  it("starts no job alone while one of its series runs", async () => {
    const [name, series] = [crypto.randomUUID(), crypto.randomUUID()];
    const [first, second] = [jobIn(series, name), jobIn(series, name)];

    await startAlone(first, series);
    expect((await take(first)).id).toBe(first.id);
    expect(await startAlone(second, series)).toBe(false);
    expect(await started([first, second])).toEqual([first]);
  });

  it.each([{ to: "done" }, { to: "failed", failure: "gone" }] as const)(
    "starts a job alone after one of its series ended with %j",
    async (move) => {
      const [name, series] = [crypto.randomUUID(), crypto.randomUUID()];
      const [first, second] = [jobIn(series, name), jobIn(series, name)];

      await startAlone(first, series);
      const runner = await take(first);

      await inJobs((store) => store.record(runner, move, NOW));
      expect(await startAlone(second, series)).toBe(true);
      expect((await take(second)).id).toBe(second.id);
    },
  );

  it("gives a job that waits no step of a later one", async () => {
    const [name, series] = [crypto.randomUUID(), crypto.randomUUID()];
    const first = jobIn(series, name);
    const [make] = first.steps;
    const steps = [...(make === undefined ? [] : [make]), { name: "more", timeoutMs: 1_000 }];

    await startAlone(first, series);
    expect(await startAlone({ ...jobIn(series, name), steps }, series)).toBe(false);
    expect(await take(first)).toMatchObject({ id: first.id, isLast: true });
  });

  it("starts a job alone with all of its steps", async () => {
    const [name, series] = [crypto.randomUUID(), crypto.randomUUID()];
    const steps = ["make", "more"].map((step) => ({ name: step, timeoutMs: 1_000 }));
    const job = { ...jobIn(series, name), steps };

    expect(await startAlone(job, series)).toBe(true);
    const runner = await take(job);

    expect(runner).toMatchObject({ step: "make", isLast: false });
    await inJobs((store) => store.record(runner, { to: "next", output: "1" }, NOW));
    expect(await take(job)).toMatchObject({ step: "more", isLast: true });
  });
};
