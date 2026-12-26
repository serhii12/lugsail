import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { noWake } from "../../src/server/app/jobs.ts";
import { execute } from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { type Budget, runDueJobs, type StepEnd } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { publicCall } from "../support/calls.ts";
import { Ai, orderReport, reportJob, ReportStore } from "../support/reports.ts";
import { runWith } from "./once.ts";

export const BUDGET: Budget = {
  forMs: 600_000,
  atOnce: 3,
  atMost: 100,
  maxRunning: 100,
  tell: () => {},
};

const ai = Layer.succeed(Ai)({ ask: ({ prompt }) => Effect.succeed(`After ${prompt}`) });

const order = (city: string) => execute(orderReport, publicCall(), { city });

// Every database runs these, because each one adds a job in its own way.
export const reportsContract = (services: () => Layer.Layer<JobStore | ReportStore>) =>
  describe("a change that starts a job", () => {
    const run = runWith(() => Layer.mergeAll(services(), ai, noWake, memoryIdempotencyStore()));

    const see = ({ id, jobId }: { readonly id: string; readonly jobId: string }) =>
      run(
        Effect.gen(function* () {
          const [reports, jobs] = [yield* ReportStore, yield* JobStore];

          return {
            report: yield* reports.find(PublicId.make(id)),
            job: Option.getOrNull(yield* jobs.find(PublicId.make(jobId))),
          };
        }),
      );

    it("has it saved with the change, and the job makes the result", async () => {
      const made = await run(order("Rome"));

      expect((await see(made)).job).toMatchObject({ status: "waiting", step: "work_out" });
      await run(runDueJobs([reportJob], BUDGET));
      expect(await see(made)).toEqual({
        report: { id: made.id, city: "Rome", body: "After 4 visits" },
        job: { id: made.jobId, status: "done", step: null, failure: null },
      });
    });

    it("has no job when it wrote nothing", async () => {
      await run(order("Oslo"));

      const again = await run(order("Oslo"));

      expect(await see(again)).toEqual({ report: null, job: null });
    });

    it("has no job when it broke", async () => {
      const ended: StepEnd[] = [];
      const budget = { ...BUDGET, tell: (end: StepEnd) => ended.push(end) };

      await run(runDueJobs([reportJob], BUDGET));
      await expect(run(order("Nowhere"))).rejects.toThrow(/./u);
      await run(runDueJobs([reportJob], budget));

      expect(ended).toEqual([]);
    });
  });
