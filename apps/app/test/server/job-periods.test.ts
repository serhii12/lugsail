import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vite-plus/test";

import { noInput } from "../../src/server/business/action/action.ts";
import {
  type JobRows,
  memoryJobStore,
} from "../../src/server/business/jobs/internal/stores/memory.ts";
import { implementJob, job, runDueJobs } from "../../src/server/business/jobs/jobs.ts";
import { BUDGET } from "../support/jobs.ts";

const SECOND = 1_000;
const HOUR = 3_600 * SECOND;

const steps = { sweep: { output: Schema.Null, timeoutMs: SECOND } };
const does = "Sweep in each period.";
const run = { sweep: () => Effect.succeed(null) };

const sweeps = [
  implementJob(job({ name: "sweep_minute", does, input: noInput, steps, everyMinutes: 1 }), run),
  implementJob(job({ name: "sweep_hour", does, input: noInput, steps, everyMinutes: 60 }), run),
  implementJob(job({ name: "sweep_day", does, input: noInput, steps, everyMinutes: 1_440 }), run),
];

// Each run is [the real time, the planned time].
const rowsAfter = (...runs: ReadonlyArray<readonly [number, number?]>) => {
  const rows: JobRows = new Map();

  const program = Effect.forEach(runs, ([clock, plannedAt]) =>
    Effect.andThen(TestClock.setTime(clock), runDueJobs(sweeps, { ...BUDGET, plannedAt })),
  ).pipe(Effect.provide(Layer.merge(memoryJobStore(rows), TestClock.layer())));

  return Effect.runPromise(program).then(() =>
    [...rows.values()].map(({ name, cause, now, runAfter, status }) => [
      name,
      cause,
      now,
      runAfter,
      status,
    ]),
  );
};

// The start of minute 4920, of hour 82, and in day 3.
const PLANNED = 82 * HOUR;

const doneAt = (now: number, [minute, hour, day]: readonly [string, string, string]) => [
  ["sweep_minute", minute, now, now, "done"],
  ["sweep_hour", hour, now, now, "done"],
  ["sweep_day", day, now, now, "done"],
];

it.each([
  ["a minute early", PLANNED - 59 * SECOND],
  ["a moment early", PLANNED - 1],
  ["on time", PLANNED],
  ["a moment late", PLANNED + 1],
  ["a day late", PLANNED + 24 * HOUR],
])("a run that comes %s does the jobs of its planned period at once", async (_name, clock) => {
  expect(await rowsAfter([clock, PLANNED])).toEqual(doneAt(clock, ["4920", "82", "3"]));
});

it("a run with no planned time does the jobs of the period that it is in", async () => {
  expect(await rowsAfter([PLANNED - 1])).toEqual(doneAt(PLANNED - 1, ["4919", "81", "3"]));
});

it("a later run in the same period starts no other job", async () => {
  const later = [PLANNED + 5 * SECOND] as const;

  expect(await rowsAfter([PLANNED - 1, PLANNED], [PLANNED + SECOND, PLANNED], later)).toEqual(
    doneAt(PLANNED - 1, ["4920", "82", "3"]),
  );
});
