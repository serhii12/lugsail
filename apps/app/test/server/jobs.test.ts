import { Effect, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";

import { noWake } from "../../src/server/app/jobs.ts";
import { execute } from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { job, runDueJobs, type StepEnd, StepFailed } from "../../src/server/business/jobs/jobs.ts";
import { type Claim, JobStore } from "../../src/server/business/jobs/store.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { publicCall } from "../support/calls.ts";
import { BUDGET } from "../support/jobs.ts";
import {
  Ai,
  type AskedAi,
  memoryReports,
  orderReport,
  reportJob,
  ReportStore,
} from "../support/reports.ts";

const SECOND = 1_000;
const HOUR = 3_600 * SECOND;

type Answer = (asked: AskedAi, turn: number) => Effect.Effect<string, StepFailed>;

const see = (jobId: PublicId) =>
  JobStore.use((store) => store.find(jobId)).pipe(Effect.map(Option.getOrThrow));

// Orders a report, and plays a schedule that looks for due work every second at first, then every minute.
const start = (answer: Answer) => {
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

const busy = new StepFailed({ outcome: "retry", code: "ai-busy" });

describe("a step that fails", () => {
  it("runs again alone, with the same key, until it works", async () => {
    const { asked, ended, order, play, tick, tickFor } = start((_asked, turn) => {
      if (turn === 1) {
        return Effect.fail(busy);
      }

      return turn === 2 ? Effect.die(new TypeError("secret prompt")) : Effect.succeed("Sunny");
    });

    const report = await play(
      Effect.gen(function* () {
        const { id } = yield* order;

        yield* tick;
        yield* tickFor(120 * SECOND, SECOND);

        return yield* ReportStore.use((store) => store.find(id));
      }),
    );

    expect(report?.body).toBe("Sunny");
    expect(new Set(asked.map(({ key }) => key)).size).toBe(1);
    expect(
      ended.map(({ step, tries, outcome, code, error }) => [step, tries, outcome, code, error]),
    ).toEqual([
      ["work_out", 1, "next", null, null],
      ["ask_ai", 1, "retry", "ai-busy", null],
      ["ask_ai", 2, "retry", "step-broke", "TypeError"],
      ["ask_ai", 3, "next", null, null],
      ["save", 1, "done", null, null],
    ]);
  });

  it("fails for good after 8 tries, before another service forgets its key", async () => {
    const { asked, ended, order, play, tick, tickFor } = start(() => Effect.fail(busy));

    const { view, beforeLast } = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* tick;
        yield* tickFor(20 * HOUR, 60 * SECOND);

        const early = asked.length;

        yield* tickFor(3 * HOUR, 60 * SECOND);

        return { view: yield* see(jobId), beforeLast: early };
      }),
    );

    expect([beforeLast, asked.length]).toEqual([7, 8]);
    expect(view).toMatchObject({ status: "failed", step: "ask_ai", failure: "ai-busy" });
    expect(ended.at(-1)).toMatchObject({ outcome: "failed", code: "ai-busy", tries: 8 });
  });

  it("is not tried again when it says so, and shows no text as its code", async () => {
    const { asked, order, play, tick, tickFor } = start(() =>
      Effect.fail(new StepFailed({ outcome: "give-up", code: "No key for ana@example.com" })),
    );

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* tick;
        yield* tickFor(HOUR, 60 * SECOND);

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(1);
    expect(view).toMatchObject({ status: "failed", failure: "step-failed" });
  });

  it("waits as long as the other service asks", async () => {
    const wait = new StepFailed({ outcome: "retry", code: "ai-busy", afterMs: HOUR });

    const { asked, order, play, tick, tickFor } = start((_asked, turn) =>
      turn === 1 ? Effect.fail(wait) : Effect.succeed("Sunny"),
    );

    const early = await play(
      Effect.gen(function* () {
        yield* order;
        yield* tick;
        yield* tickFor(HOUR - 60 * SECOND, 60 * SECOND);

        const before = asked.length;

        yield* tickFor(120 * SECOND, 60 * SECOND);

        return before;
      }),
    );

    expect([early, asked.length]).toEqual([1, 2]);
  });
});

const STOP = 23 * HOUR;

const waitFor = (afterMs: number) => new StepFailed({ outcome: "retry", code: "ai-busy", afterMs });

describe("the stop, 23 hours after the first try", () => {
  it.each([
    ["a try right at it", STOP, 2, "done"],
    ["no try after it, when the schedule comes late", STOP + 1, 1, "failed"],
  ])("allows %s", async (_name, at, tries, status) => {
    const { asked, order, play, tick } = start((_asked, turn) =>
      turn === 1 ? Effect.fail(waitFor(STOP)) : Effect.succeed("Sunny"),
    );

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* tick;
        yield* TestClock.adjust(at);
        yield* tick;

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(tries);
    expect(view).toMatchObject({
      status,
      failure: status === "failed" ? "too-late" : null,
    });
  });

  it("ends a job at once when the other service asks to wait past it", async () => {
    const { asked, ended, order, play, tick } = start(() => Effect.fail(waitFor(STOP + 1)));

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* tick;

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(1);
    expect(view).toMatchObject({ status: "failed", failure: "too-late" });
    // The log still says why it had to wait.
    expect(ended.at(-1)).toMatchObject({ outcome: "failed", code: "ai-busy" });
  });
});

describe("a step that does not end", () => {
  it("is cut off at its limit, which ends its calls to other services", async () => {
    const { asked, ended, order, play, tick } = start(() => Effect.never);

    await play(
      Effect.gen(function* () {
        yield* order;

        const running = yield* Effect.forkChild(tick);

        yield* TestClock.adjust(120 * SECOND);
        yield* Fiber.join(running);
      }),
    );

    expect(asked[0]?.signal.aborted).toBe(true);
    expect(ended.at(-1)).toMatchObject({ step: "ask_ai", outcome: "retry", code: "timed-out" });
  });

  it("goes back at once when the host stops", async () => {
    const { asked, order, play, tick } = start(() => Effect.never);

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;
        const running = yield* Effect.forkChild(tick);

        yield* TestClock.adjust(SECOND);
        yield* Fiber.interrupt(running);

        return yield* see(jobId);
      }),
    );

    expect(asked[0]?.signal.aborted).toBe(true);
    expect(view).toMatchObject({ status: "waiting", step: "ask_ai" });
  });

  it.each([
    ["every runner went silent", 9, 3 * 60 * SECOND, "runner-lost"],
    ["its first try is a day old", 2, 24 * HOUR, "too-late"],
  ])("fails with no more tries when %s", async (_name, turns, pause, failure) => {
    const { asked, order, play, tick } = start(() => Effect.succeed("Sunny"));

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;
        const store = yield* JobStore;

        yield* runDueJobs([reportJob], { ...BUDGET, atMost: 1 });

        // Takes the job and never says how it went.
        yield* Effect.forEach(Array.from({ length: turns - 1 }).keys(), (turn) =>
          Effect.andThen(
            store.claim({
              names: [reportJob.job.name],
              fitsMs: HOUR,
              maxRunning: 10,
              now: turn * pause,
            }),
            TestClock.adjust(pause),
          ),
        );
        yield* tick;

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(0);
    expect(view).toMatchObject({ status: "failed", step: "ask_ai", failure });
  });
});

describe("a run", () => {
  it("starts only steps whose limit fits in its time", async () => {
    const { asked, order, play } = start(() => Effect.succeed("Sunny"));

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* runDueJobs([reportJob], { ...BUDGET, forMs: 25 * SECOND });

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(0);
    expect(view).toMatchObject({ status: "waiting", step: "ask_ai" });
  });
});

describe("a claim that comes back late", () => {
  it("starts no step that does not fit any more, and uses up no try", async () => {
    const { asked, ended, order, play, tick } = start(() => Effect.succeed("Sunny"));

    const slow = Layer.effect(JobStore)(
      Effect.map(JobStore, (store) => ({
        ...store,
        claim: (claim: Claim) => Effect.tap(store.claim(claim), TestClock.adjust(2 * SECOND)),
      })),
    );

    const early = await play(
      Effect.gen(function* () {
        yield* order;
        // Enough for the 120 seconds of ask_ai when it is claimed, and too little 2 seconds later.
        yield* runDueJobs([reportJob], { ...BUDGET, atOnce: 1, forMs: 123 * SECOND }).pipe(
          Effect.provide(slow),
        );

        const before = asked.length;

        yield* tick;

        return before;
      }),
    );

    expect([early, asked.length]).toEqual([0, 1]);
    expect(ended.find(({ step }) => step === "ask_ai")).toMatchObject({ tries: 1 });
  });
});

describe("a job", () => {
  it.each([
    ["with a limit over 10 minutes", { ask: { output: Schema.Null, timeoutMs: 600_001 } }],
    [
      "with a number as a step, which would run first",
      { 2: { output: Schema.Null, timeoutMs: 1 } },
    ],
    ["with no step", {}],
  ])("%s stops the start-up", (_name, steps) => {
    expect(() =>
      job({ name: "bad_job", does: "Break a rule.", input: Schema.Struct({}), steps }),
    ).toThrow("bad_job: ");
  });
});
