import { Effect, type Layer, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  HOLD_MOVES,
  type JobEvent,
  type JobState,
  LEASE_MARGIN_MS,
  stateOf,
  TRIES_AFTER_LET_GO,
} from "../../src/server/business/jobs/internal/moves.ts";
import { JobStatus } from "../../src/server/business/jobs/jobs.ts";
import type {
  Held,
  JobMove,
  JobStore,
  JobStoreContract,
} from "../../src/server/business/jobs/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { claimOf, job, NOW, runWith } from "./job-store.ts";

const LEASE = 90_000;

const HoldRow = Schema.Struct({
  status: JobStatus,
  // Not every database has booleans.
  held: Schema.Union([Schema.Boolean, Schema.Literals([0, 1])]),
  leaseUntil: Schema.NullOr(Schema.Number),
  tries: Schema.Int,
});

const decodeRow = Schema.decodeUnknownSync(HoldRow);

export const decodeHoldRow = (...found: Parameters<typeof decodeRow>) => {
  const { held, ...row } = decodeRow(...found);

  return { ...row, held: Boolean(held) };
};

// What the contract of the store does not show.
export interface HoldTools {
  // As the store of a feature does it, with `jobs/start`.
  readonly hold: (id: PublicId, now: number) => Promise<void>;
  readonly letGo: (id: PublicId, now: number) => Promise<void>;
  // The row as it is saved. `tries` is of the step that is next.
  readonly read: (id: PublicId) => Promise<ReturnType<typeof decodeHoldRow>>;
}

const EVENTS: ReadonlyArray<JobEvent> = [
  "claim",
  "put-on-hold",
  "let-go",
  "lease-ran-out",
  "step-ended",
  "job-done",
  "job-failed",
];

// A way to each state. Each one spends a try, so that a let-go that gives it back shows.
const WAYS: Readonly<Record<JobState, ReadonlyArray<JobEvent>>> = {
  waiting: ["claim", "step-ended"],
  "on-hold": ["claim", "step-ended", "put-on-hold"],
  running: ["claim"],
  "running-on-hold": ["claim", "put-on-hold"],
  "lease-over": ["claim", "lease-ran-out"],
  "lease-over-on-hold": ["claim", "put-on-hold", "lease-ran-out"],
  done: ["claim", "job-done"],
  failed: ["claim", "job-failed"],
};

const STATES: ReadonlyArray<JobState> = [
  "waiting",
  "on-hold",
  "running",
  "running-on-hold",
  "lease-over",
  "lease-over-on-hold",
  "done",
  "failed",
];

const triesAfter = (state: JobState, event: JobEvent, tries: number): number => {
  if (event === "let-go") {
    return Math.min(tries, TRIES_AFTER_LET_GO[state] ?? tries);
  }

  return event === "claim" && HOLD_MOVES[state].claim !== undefined ? tries + 1 : tries;
};

// A job of one step, and what can happen to it. The clock moves only when the lease runs out.
const newOne = (store: JobStoreContract, tools: HoldTools) => {
  const name = crypto.randomUUID();
  const added = job(name, { steps: [{ name: "ask", timeoutMs: LEASE - LEASE_MARGIN_MS }] });
  let now = NOW;
  let runner: Held | null = null;

  // By the runner that had the job last, also when it lost it.
  const record = (move: JobMove) =>
    runner === null ? Effect.void : Effect.asVoid(store.record(runner, move, now));

  const happen: Readonly<Record<JobEvent, () => Effect.Effect<void>>> = {
    claim: () =>
      Effect.map(store.claim(claimOf(name, { now })), (found) => {
        runner = Option.getOrElse(found, () => runner);
      }),
    "put-on-hold": () => Effect.promise(() => tools.hold(added.id, now)),
    "let-go": () => Effect.promise(() => tools.letGo(added.id, now)),
    "lease-ran-out": () =>
      Effect.sync(() => {
        now += LEASE;
      }),
    "step-ended": () => record({ to: "retry", at: now }),
    "job-done": () => record({ to: "done" }),
    "job-failed": () => record({ to: "failed", failure: "gone" }),
  };

  const look = Effect.map(
    Effect.promise(() => tools.read(added.id)),
    (row) => ({ state: stateOf(row, now), tries: row.tries }),
  );

  return Effect.as(store.add([added]), {
    id: added.id,
    happen,
    look,
    record,
    now: () => now,
    last: () => runner,
  });
};

export const jobHoldContract = (services: () => Layer.Layer<JobStore>, tools: HoldTools) =>
  describe("a job on hold", () => {
    const run = runWith(services);

    it.each(STATES)("moves from %s only as the table says", async (state) => {
      const seen = await run((store) =>
        Effect.forEach(EVENTS, (event) =>
          Effect.gen(function* () {
            const { happen, look } = yield* newOne(store, tools);

            yield* Effect.forEach(WAYS[state], (step) => happen[step]());
            const before = yield* look;

            yield* happen[event]();

            return { event, before, after: yield* look };
          }),
        ),
      );

      expect(seen).toEqual(
        EVENTS.map((event) => ({
          event,
          before: { state, tries: 1 },
          after: { state: HOLD_MOVES[state][event] ?? state, tries: triesAfter(state, event, 1) },
        })),
      );
    });

    it.each<[string, ReadonlyArray<JobEvent>]>([
      ["is done", ["claim", "put-on-hold", "job-done"]],
      ["failed", ["claim", "put-on-hold", "job-failed"]],
      ["is done after its lease", ["claim", "put-on-hold", "lease-ran-out", "job-done"]],
    ])("is not on hold any more when it %s", async (_case, way) => {
      const held = await run((store) =>
        Effect.gen(function* () {
          const { happen, id } = yield* newOne(store, tools);

          yield* Effect.forEach(way, (step) => happen[step]());

          return (yield* Effect.promise(() => tools.read(id))).held;
        }),
      );

      expect(held).toBe(false);
    });

    it("stays on hold when its runner gives it back", async () => {
      const held = await run((store) =>
        Effect.gen(function* () {
          const { happen, id } = yield* newOne(store, tools);

          yield* Effect.forEach(["claim", "put-on-hold", "step-ended"] as const, (step) =>
            happen[step](),
          );

          return (yield* Effect.promise(() => tools.read(id))).held;
        }),
      );

      expect(held).toBe(true);
    });

    // The runner was silent for longer than its lease, on the third try, and then it answers.
    it.each<[string, (now: number) => JobMove, object, (letGoAt: number) => object]>([
      [
        "failed, and seven tries are left",
        (now) => ({ to: "retry", at: now }),
        { state: "waiting", tries: 1 },
        (letGoAt) => ({ tries: 2, firstTriedAt: letGoAt }),
      ],
      [
        "gives the step back, and all eight tries are left",
        (now) => ({ to: "back", at: now }),
        { state: "waiting", tries: 0 },
        (letGoAt) => ({ tries: 1, firstTriedAt: letGoAt }),
      ],
      [
        "is done",
        () => ({ to: "done" }),
        { state: "done", tries: 1 },
        () => ({ tries: 3, firstTriedAt: NOW }),
      ],
    ])("saves a late answer after a let-go: the step %s", async (_case, move, after, next) => {
      const seen = await run((store) =>
        Effect.gen(function* () {
          const { happen, last, look, now, record } = yield* newOne(store, tools);

          yield* Effect.forEach(
            [
              "claim",
              "lease-ran-out",
              "claim",
              "lease-ran-out",
              "claim",
              "put-on-hold",
              "lease-ran-out",
              "let-go",
            ] as const,
            (step) => happen[step](),
          );

          const letGoAt = now();

          yield* record(move(now()));
          const saved = yield* look;

          // A job that ended is not handed out, so the last claim stays the third.
          yield* happen.claim();

          return { saved, letGoAt, last: last() };
        }),
      );

      expect(seen.saved).toEqual(after);
      expect(seen.last).toMatchObject(next(seen.letGoAt));
    });
  });
