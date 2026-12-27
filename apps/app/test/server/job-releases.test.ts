import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";

import { noWake } from "../../src/server/app/jobs.ts";
import { type Email, emailLayer, newMailJob } from "../../src/server/business/email/email.ts";
import { sendEmail } from "../../src/server/business/email/ready.ts";
import { memoryJobStore } from "../../src/server/business/jobs/internal/stores/memory.ts";
import { implementJob, runDueJobs } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { createFakeResend } from "../../src/server/e2e/fake-resend.ts";
import { BUDGET } from "../support/jobs.ts";
import { emailThrough, mailTo, reportReady } from "../support/mails.ts";
import { see, startReports } from "../support/report-runs.ts";
import { makeReport } from "../support/reports.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("a release that cannot run a step", () => {
  // An older release, from before the job asked an AI. It is not declared, because the name is taken.
  const { work_out: workOut } = makeReport.steps;

  const older = implementJob(
    { ...makeReport, steps: { work_out: workOut } },
    { work_out: ({ input }) => Effect.succeed({ visits: input.topic.length }) },
  );

  it("leaves it to one that can, and uses up no try", async () => {
    const { asked, ended, order, play, tick } = startReports(() => Effect.succeed("Sunny"));

    const view = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* runDueJobs([older], BUDGET);
        yield* TestClock.adjust(MINUTE);
        yield* tick;

        return yield* see(jobId);
      }),
    );

    expect(asked).toHaveLength(1);
    expect(view.status).toBe("done");
    expect(ended.find(({ step }) => step === "ask_ai")).toMatchObject({ tries: 1 });
  });

  it.each([
    ["no release knows the step", [older], "unknown-step"],
    ["no release knows the job", [], "unknown-job"],
  ])("lets it end at the stop when %s", async (_name, ready, failure) => {
    const { order, play } = startReports(() => Effect.succeed("Sunny"));

    const hours = (count: number) =>
      Effect.forEach(
        Array.from({ length: count }),
        () => Effect.andThen(TestClock.adjust(HOUR), runDueJobs(ready, BUDGET)),
        { discard: true },
      );

    const [before, after] = await play(
      Effect.gen(function* () {
        const { jobId } = yield* order;

        yield* runDueJobs(ready, BUDGET);
        yield* hours(22);

        const early = yield* see(jobId);

        yield* hours(2);

        return [early, yield* see(jobId)];
      }),
    );

    expect(before?.status).toBe("waiting");
    expect(after).toMatchObject({ status: "failed", failure });
  });
});

const run = (mail: Layer.Layer<Email>, atMost: number) =>
  runDueJobs([sendEmail], { ...BUDGET, atMost, atOnce: 1 }).pipe(Effect.provide(mail));

// A release with mail off and one with mail on, on the same jobs.
const twoReleases = () => {
  const resend = createFakeResend();
  const jobs = memoryJobStore(new Map());

  return {
    resend,
    off: run(emailLayer(null), 10),
    on: (atMost = 10) => run(emailThrough(resend.send), atMost),
    play: <A>(program: Effect.Effect<A, unknown, JobStore>) =>
      Effect.runPromise(Effect.provide(program, Layer.mergeAll(jobs, noWake, TestClock.layer()))),
  };
};

describe("a mail during a deploy", () => {
  it("arrives once when a release with no mail takes both of its steps first", async () => {
    const { resend, off, on, play } = twoReleases();

    const view = await play(
      Effect.gen(function* () {
        const store = yield* JobStore;
        const added = newMailJob(reportReady, mailTo(), { cause: "order-1", now: 0 });

        yield* store.add([added]);
        yield* off;
        yield* TestClock.adjust(MINUTE);
        // Only the text.
        yield* on(1);
        yield* off;
        yield* TestClock.adjust(MINUTE);
        yield* on();

        return Option.getOrThrow(yield* store.find(added.id));
      }),
    );

    expect(view.status).toBe("done");
    expect(resend.mails).toHaveLength(1);
  });

  it("fails at the stop when no release sends mail, and says why", async () => {
    const { off, play } = twoReleases();

    const view = await play(
      Effect.gen(function* () {
        const store = yield* JobStore;
        const added = newMailJob(reportReady, mailTo(), { cause: "order-1", now: 0 });

        yield* store.add([added]);
        yield* off;
        yield* Effect.forEach(Array.from({ length: 24 }), () =>
          Effect.andThen(TestClock.adjust(60 * MINUTE), off),
        );

        return Option.getOrThrow(yield* store.find(added.id));
      }),
    );

    expect(view).toMatchObject({ status: "failed", failure: "mail-is-off" });
  });
});
