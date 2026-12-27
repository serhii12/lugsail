import { Effect, type Layer, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  HOLD_MOVES,
  type JobEvent,
  type JobState,
  LEASE_MARGIN_MS,
  stateOf,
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
  firstTriedAt: Schema.NullOr(Schema.Number),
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
  // The row as it is saved. `tries` and `firstTriedAt` are of the step that is next.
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
  "run-again",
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
  "failed-on-hold": ["claim", "put-on-hold", "job-failed"],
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
  "failed-on-hold",
];

const triesAfter = (state: JobState, event: JobEvent, tries: number): number => {
  if (event === "let-go" || event === "run-again") {
    return HOLD_MOVES[state][event] === "waiting" ? 0 : tries;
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
    runner === null ? Effect.succeed(false) : store.record(runner, move, now);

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
    "step-ended": () => Effect.asVoid(record({ to: "retry", at: now })),
    "job-done": () => Effect.asVoid(record({ to: "done" })),
    "job-failed": () => Effect.asVoid(record({ to: "failed", failure: "gone" })),
    "run-again": () =>
      Effect.flatMap(Effect.map(store.look(added.id), Option.getOrThrow), (seen) =>
        Effect.asVoid(store.runAgain({ ...seen, window: "kept" }, now)),
      ),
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
      ["is done after its lease", ["claim", "put-on-hold", "lease-ran-out", "job-done"]],
      ["is done before the hold", ["claim", "job-done", "put-on-hold"]],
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

    it.each<[string, ReadonlyArray<JobEvent>]>([
      ["it fails", ["claim", "put-on-hold", "job-failed"]],
      ["it fails after its lease", ["claim", "put-on-hold", "lease-ran-out", "job-failed"]],
      ["the hold comes after it failed", ["claim", "job-failed", "put-on-hold"]],
    ])("is failed and on hold when %s", async (_case, way) => {
      const row = await run((store) =>
        Effect.gen(function* () {
          const { happen, id } = yield* newOne(store, tools);

          yield* Effect.forEach(way, (step) => happen[step]());

          return yield* Effect.promise(() => tools.read(id));
        }),
      );

      expect(row).toMatchObject({ status: "failed", held: true });
    });

    it("stays failed after a let-go, with its tries and its first try, and no runner takes it", async () => {
      const seen = await run((store) =>
        Effect.gen(function* () {
          const { happen, id, last } = yield* newOne(store, tools);
          const row = Effect.promise(() => tools.read(id));

          // The second try fails, so the tries and the first try are both worth keeping.
          yield* Effect.forEach(
            ["claim", "lease-ran-out", "claim", "job-failed", "put-on-hold"] as const,
            (step) => happen[step](),
          );

          const [runner, before] = [last(), yield* row];

          yield* happen["let-go"]();

          const after = yield* row;

          yield* happen["lease-ran-out"]();
          yield* happen.claim();

          return { before, after, isTaken: last() !== runner };
        }),
      );

      expect(seen.before).toMatchObject({
        status: "failed",
        held: true,
        tries: 2,
        firstTriedAt: NOW,
      });
      expect(seen.after).toEqual({ ...seen.before, held: false });
      expect(seen.isTaken).toBe(false);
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

    // The runner was silent for longer than its lease, on the third try, and answers after the let-go.
    it.each<[string, (now: number) => JobMove]>([
      ["success", () => ({ to: "done" })],
      ["failure", (now) => ({ to: "retry", at: now })],
      ["failure for good", () => ({ to: "failed", failure: "gone" })],
      ["give-back", (now) => ({ to: "back", at: now })],
    ])("drops a late %s after a let-go, and the step runs again", async (_case, move) => {
      const seen = await run((store) =>
        Effect.gen(function* () {
          const { happen, id, last, look, now, record } = yield* newOne(store, tools);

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

          const row = Effect.promise(() => tools.read(id));
          const [silent, before] = [last(), yield* row];
          const isSaved = yield* record(move(now()));
          const after = yield* row;

          // Nobody takes the job for a while.
          yield* happen["lease-ran-out"]();
          yield* happen.claim();

          const next = last();

          yield* happen["job-done"]();

          return { silent, before, isSaved, after, next, now: now(), end: yield* look };
        }),
      );

      expect(seen.before).toMatchObject({ status: "waiting", held: false, tries: 0 });
      expect({ isSaved: seen.isSaved, after: seen.after }).toEqual({
        isSaved: false,
        after: seen.before,
      });
      // The same job and step, so its key is the same. The 23 hours count from this claim.
      expect(seen.next).toMatchObject({
        id: seen.silent?.id,
        step: "ask",
        tries: 1,
        firstTriedAt: seen.now,
      });
      expect(seen.next?.runner).not.toBe(seen.silent?.runner);
      expect(seen.end).toEqual({ state: "done", tries: 1 });
    });
  });
