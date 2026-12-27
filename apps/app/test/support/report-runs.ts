import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { noWake } from "../../src/server/app/jobs.ts";
import { execute } from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { runDueJobs, type StepEnd, type StepFailed } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { publicCall } from "./calls.ts";
import { BUDGET } from "./jobs.ts";
import { Ai, type AskedAi, memoryReports, orderReport, reportJob } from "./reports.ts";

type Answer = (asked: AskedAi, turn: number) => Effect.Effect<string, StepFailed>;

export const see = (jobId: PublicId) =>
  JobStore.use((store) => store.find(jobId)).pipe(Effect.map(Option.getOrThrow));

// Orders a report, and plays a schedule that looks for due work every second at first, then every minute.
export const startReports = (answer: Answer) => {
  const asked: AskedAi[] = [];
  const ended: StepEnd[] = [];

  const ai = Layer.succeed(Ai)({
    ask: (question) =>
      Effect.suspend(() => {
        asked.push(question);

        return answer(question, asked.length);
      }),
  });

  const budget = { ...BUDGET, tell: (end: StepEnd) => ended.push(end) };
  const tick = runDueJobs([reportJob], budget);
  const order = execute(orderReport, publicCall(), { city: "Rome" });

  const services = Layer.mergeAll(
    memoryReports(),
    memoryIdempotencyStore(),
    ai,
    noWake,
    TestClock.layer(),
  );

  return {
    asked,
    ended,
    tick,
    order: Effect.map(order, ({ id, jobId }) => ({
      id: PublicId.make(id),
      jobId: PublicId.make(jobId),
    })),
    tickFor: (ms: number, every: number) =>
      Effect.forEach(Array.from({ length: Math.ceil(ms / every) }), () =>
        Effect.andThen(TestClock.adjust(every), tick),
      ),
    play: <A>(program: Effect.Effect<A, unknown, Layer.Success<typeof services>>) =>
      Effect.runPromise(Effect.provide(program, services)),
  };
};
