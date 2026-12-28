import { Effect, type Layer } from "effect";
import { expect, it } from "vite-plus/test";

import {
  type FailedJob,
  findFailedJob,
  runJobAgain,
} from "../../src/server/business/jobs/operator.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { ownTimes } from "../support/own-time.ts";
import type { HoldTools } from "./job-hold.ts";
import { claimOf, held, job } from "./job-store.ts";

const DAY = 24 * 60;

// For a database that runs a job again in two steps. `reset` does only the first of them.
export const jobRunHalfwayContract = (
  services: () => Layer.Layer<JobStore>,
  tools: HoldTools,
  reset: (seen: FailedJob) => Promise<void>,
) => {
  const { goTo } = ownTimes();

  const run = <A>(program: Effect.Effect<A, never, JobStore>): Promise<A> =>
    Effect.runPromise(Effect.provide(program, services()));

  it("does not take an old yes, when the step was reset since then", async () => {
    const added = job(crypto.randomUUID(), { now: Date.now() });

    await run(
      JobStore.use((store) =>
        Effect.gen(function* () {
          yield* store.add([added]);
          const runner = yield* held(store.claim(claimOf(added.name, { now: Date.now() })));

          yield* store.record(runner, { to: "failed", failure: "gone" }, Date.now());
        }),
      ),
    );
    goTo(DAY);

    const seen = await run(findFailedJob(added.id));

    if (seen.outcome !== "failed") {
      throw new Error(`The job is ${seen.outcome}`);
    }

    expect(seen.window).toBe("new");
    await reset(seen);

    const before = await tools.read(added.id);

    expect(before).toMatchObject({ status: "failed", tries: 0, firstTriedAt: null });
    expect(await run(runJobAgain(seen))).toEqual({ outcome: "not-failed" });
    expect(await tools.read(added.id)).toEqual(before);

    // A person who looks again sees the step as it is.
    expect(await run(runJobAgain({ ...seen, firstTriedAt: null }))).toMatchObject({
      outcome: "started",
    });
  });
};
