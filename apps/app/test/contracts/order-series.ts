import type { Effect } from "effect";
import { expect, it } from "vite-plus/test";

import type { NewJob } from "../../src/server/business/jobs/jobs.ts";
import type { OrderStoreContract } from "../../src/server/business/orders/store.ts";
import { newJob } from "./order-database.ts";

// Jobs that ask the same thing again. payments-repair.ts holds how many there may be.
export const orderSeriesContract = (
  run: <A, E>(use: (store: OrderStoreContract) => Effect.Effect<A, E>) => Promise<A>,
  started: (jobs: ReadonlyArray<NewJob>) => Promise<ReadonlyArray<NewJob>>,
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
};
