import { Effect, type Layer, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Budget,
  implementJob,
  job as declare,
  runDueJobs,
  type StepCall,
  StepFailed,
} from "../../src/server/business/jobs/jobs.ts";
import {
  type FailedJob,
  findFailedJob,
  runJobAgain,
} from "../../src/server/business/jobs/operator.ts";
import { type AgainWindow, JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";
import { ownTimes } from "../support/own-time.ts";
import type { HoldTools } from "./job-hold.ts";
import { claimOf, held, job } from "./job-store.ts";

const HOUR = 60;

const BUDGET: Budget = {
  forMs: 600_000,
  atOnce: 1,
  atMost: 20,
  maxRunning: 1_000,
  tell: () => {},
};

const declared = declare({
  name: "send_probe",
  does: "Work something out, and send it.",
  input: Schema.Struct({}),
  steps: {
    work_out: { output: Schema.String, timeoutMs: 1_000 },
    send_it: { output: Schema.Null, timeoutMs: 1_000 },
  },
});

// The job with a second step that a test can break. It keeps what each step was called with.
const probe = () => {
  const works: Array<string> = [];
  const sends: Array<{ readonly key: string; readonly made: string }> = [];
  let isBroken = true;

  const ready = implementJob(declared, {
    work_out: ({ jobId }) =>
      Effect.sync(() => {
        works.push(jobId);

        return "worked out";
      }),
    send_it: ({ key, made }: StepCall<typeof declared>) =>
      Effect.suspend(() => {
        sends.push({ key, made: made("work_out") });

        return isBroken
          ? Effect.fail(new StepFailed({ outcome: "give-up", code: "refused" }))
          : Effect.succeed(null);
      }),
  });

  return {
    runJobs: runDueJobs([ready], BUDGET),
    fix: () => {
      isBroken = false;
    },
    works,
    sends,
  };
};

const runIn =
  (services: () => Layer.Layer<JobStore>) =>
  <A>(program: Effect.Effect<A, never, JobStore>): Promise<A> =>
    Effect.runPromise(Effect.provide(program, services()));

export const jobRunAgainContract = (services: () => Layer.Layer<JobStore>, tools: HoldTools) =>
  describe("a failed job that a person runs again", () => {
    const run = runIn(services);
    const { goTo } = ownTimes();

    // The first step is done, and the second one failed right now.
    const failed = async () => {
      const name = crypto.randomUUID();
      const added = job(name, { now: Date.now() });

      await run(
        JobStore.use((store) =>
          Effect.gen(function* () {
            yield* store.add([added]);
            const first = yield* held(store.claim(claimOf(name, { now: Date.now() })));

            yield* store.record(first, { to: "next", output: '"made"' }, Date.now());
            const second = yield* held(store.claim(claimOf(name, { now: Date.now() })));

            yield* store.record(second, { to: "failed", failure: "gone" }, Date.now());
          }),
        ),
      );

      return added.id;
    };

    const seenAs = async (id: PublicId): Promise<FailedJob> => {
      const found = await run(findFailedJob(id));

      if (found.outcome !== "failed") {
        throw new Error(`The job is ${found.outcome}`);
      }

      return found;
    };

    const nextOf = (id: PublicId) =>
      run(
        JobStore.use((store) =>
          Effect.gen(function* () {
            const { name } = Option.getOrThrow(yield* store.look(id));

            return Option.getOrNull(yield* store.claim(claimOf(name, { now: Date.now() })));
          }),
        ),
      );

    it("shows what a person must know, and no input", async () => {
      const at = Date.now();
      const id = await failed();
      const found = await seenAs(id);

      expect(found).toEqual({
        outcome: "failed",
        id,
        ref: id.slice(0, 8),
        name: expect.any(String),
        step: "save",
        failedAt: at,
        firstTriedAt: at,
        window: "kept",
      });
    });

    it("starts, and goes on at its step with what the earlier one made", async () => {
      const id = await failed();

      goTo(5);
      expect(await run(runJobAgain(await seenAs(id)))).toEqual({
        outcome: "started",
        ref: id.slice(0, 8),
        window: "kept",
      });
      expect(await run(JobStore.use((store) => store.find(id)))).toEqual(
        Option.some({ id, status: "waiting", step: "save", failure: null }),
      );
      expect(await nextOf(id)).toMatchObject({
        id,
        step: "save",
        tries: 1,
        made: new Map([["ask", '"made"']]),
      });
    });

    it.each(["none", "only the start of the ID", "nothing"])("is not found by %s", async (what) => {
      const id = await failed();
      const typed = { none: newPublicId(), nothing: "" }[what] ?? id.slice(0, 8);

      expect(await run(findFailedJob(typed))).toEqual({ outcome: "not-found" });
    });

    it("is not found when it was removed after the person looked", async () => {
      const seen = await seenAs(await failed());

      await run(JobStore.use((store) => store.purge(Date.now() + 1)));
      expect(await run(runJobAgain(seen))).toEqual({ outcome: "not-found" });
    });

    it("is refused while it waits or runs, and when it is done", async () => {
      const name = crypto.randomUUID();
      const added = job(name, { now: Date.now(), steps: [{ name: "ask", timeoutMs: 1_000 }] });

      const outcomes = await run(
        JobStore.use((store) =>
          Effect.gen(function* () {
            const outcome = Effect.map(findFailedJob(added.id), (found) => found.outcome);

            yield* store.add([added]);
            const waiting = yield* outcome;
            const runner = yield* held(store.claim(claimOf(name, { now: Date.now() })));
            const running = yield* outcome;

            yield* store.record(runner, { to: "done" }, Date.now());

            return [waiting, running, yield* outcome];
          }),
        ),
      );

      expect(outcomes).toEqual(["not-failed", "not-failed", "not-failed"]);
    });

    it("is refused on hold, also when the hold came after the person looked", async () => {
      const id = await failed();
      const seen = await seenAs(id);

      await tools.hold(id, Date.now());

      const before = await tools.read(id);

      expect(await run(findFailedJob(id))).toEqual({ outcome: "on-hold" });
      expect(await run(runJobAgain(seen))).toEqual({ outcome: "on-hold" });
      expect(await tools.read(id)).toEqual(before);
      expect(before).toMatchObject({ status: "failed", held: true, tries: 1 });

      // The money is there again, so a person may.
      await tools.letGo(id, Date.now());
      expect(await run(runJobAgain(seen))).toMatchObject({ outcome: "started" });
    });

    it.each<[string, Partial<Pick<FailedJob, "step" | "firstTriedAt" | "failedAt">>]>([
      ["another step", { step: "ask" }],
      ["another first try", { firstTriedAt: 1 }],
      ["no first try", { firstTriedAt: null }],
      ["another time of the failure", { failedAt: 1 }],
    ])("changes nothing when the person saw %s", async (_case, other) => {
      const id = await failed();
      const seen = { ...(await seenAs(id)), ...other };
      const before = await tools.read(id);

      goTo(1);

      const windows: ReadonlyArray<AgainWindow> = ["kept", "new"];

      const started = await run(
        JobStore.use((store) =>
          Effect.forEach(windows, (window) => store.runAgain({ ...seen, window }, Date.now())),
        ),
      );

      expect(started).toEqual([false, false]);
      expect(await run(runJobAgain(seen))).toEqual({ outcome: "not-failed" });
      expect(await tools.read(id)).toEqual(before);
    });

    it("changes nothing the second time, also when a runner has it by then", async () => {
      const id = await failed();
      const seen = await seenAs(id);
      const again = () => run(JobStore.use((store) => store.runAgain(seen, Date.now())));

      expect(await again()).toBe(true);

      const waiting = await tools.read(id);

      goTo(1);
      expect(await again()).toBe(false);
      expect(await tools.read(id)).toEqual(waiting);

      await nextOf(id);

      const running = await tools.read(id);

      expect(await again()).toBe(false);
      expect(await tools.read(id)).toEqual(running);
      expect(running).toMatchObject({ status: "running", tries: 1 });
    });

    it("starts once when two people say yes at once", async () => {
      const seen = await seenAs(await failed());
      const ended = await Promise.all([run(runJobAgain(seen)), run(runJobAgain(seen))]);

      expect(ended.map(({ outcome }) => outcome).toSorted()).toEqual(["not-failed", "started"]);
    });

    // The real runner, with its own rule of 23 hours.
    const failedProbe = async () => {
      const { runJobs, ...rest } = probe();

      const added = job(declared.name, {
        input: "{}",
        now: Date.now(),
        steps: Object.entries(declared.steps).map(([name, { timeoutMs }]) => ({ name, timeoutMs })),
      });

      await run(
        Effect.andThen(
          JobStore.use((store) => store.add([added])),
          runJobs,
        ),
      );

      return { ...rest, id: added.id, firstTriedAt: Date.now(), runJobs: () => run(runJobs) };
    };

    it.each<[AgainWindow, number]>([
      ["kept", 23 * HOUR - 1],
      ["new", 23 * HOUR],
      ["new", 24 * 7 * HOUR],
    ])("has the window %s after %i minutes, and the runner takes it", async (window, minutes) => {
      const { id, fix, firstTriedAt, runJobs, sends, works } = await failedProbe();

      goTo(minutes);
      fix();

      const seen = await seenAs(id);

      expect(seen).toMatchObject({ step: "send_it", window, firstTriedAt });
      expect(await run(runJobAgain(seen))).toMatchObject({ outcome: "started", window });
      expect(await tools.read(id)).toMatchObject({
        status: "waiting",
        tries: 0,
        firstTriedAt: window === "kept" ? firstTriedAt : null,
      });
      await runJobs();

      // The same key both times, and the first step ran once.
      const sent = { key: `send_probe/send_it/${id}`, made: "worked out" };

      expect(await tools.read(id)).toMatchObject({ status: "done" });
      expect({ works, sends }).toEqual({ works: [id], sends: [sent, sent] });
    });

    it("does not take a yes to an earlier failure, when it failed again since then", async () => {
      const { id, runJobs, sends } = await failedProbe();
      const [first, second] = [await seenAs(id), await seenAs(id)];

      goTo(5);
      expect(await run(runJobAgain(first))).toMatchObject({ outcome: "started" });
      await runJobs();

      const before = await tools.read(id);

      // The same step, with the same first try.
      expect(before).toMatchObject({ status: "failed", firstTriedAt: first.firstTriedAt });
      expect(await run(runJobAgain(second))).toEqual({ outcome: "not-failed" });
      expect(await tools.read(id)).toEqual(before);
      expect(sends).toHaveLength(2);
    });

    it("still ends a kept step when its 23 hours are over, and starts it new after that", async () => {
      const { id, fix, runJobs, sends } = await failedProbe();

      goTo(22 * HOUR);
      fix();
      await run(runJobAgain(await seenAs(id)));
      goTo(23 * HOUR + 1);
      await runJobs();

      expect(await run(JobStore.use((store) => store.find(id)))).toEqual(
        Option.some({ id, status: "failed", step: "send_it", failure: "too-late" }),
      );
      expect(sends).toHaveLength(1);

      const seen = await seenAs(id);

      expect(seen.window).toBe("new");
      await run(runJobAgain(seen));
      await runJobs();
      expect(await tools.read(id)).toMatchObject({ status: "done" });
      expect(sends).toHaveLength(2);
    });
  });
