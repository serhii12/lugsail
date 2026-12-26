import { Effect, Exit, type Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { JOB_MOVES, JobStatus } from "../../src/server/business/jobs/jobs.ts";
import {
  type Claim,
  type Held,
  JobStore,
  type JobStoreContract,
  type NewJob,
} from "../../src/server/business/jobs/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const LEASE = 90_000;

const job = (name: string, change: Partial<NewJob> = {}): NewJob => ({
  id: newPublicId(),
  name,
  cause: crypto.randomUUID(),
  input: '{"city":"Rome"}',
  steps: [
    { name: "ask", timeoutMs: MINUTE },
    { name: "save", timeoutMs: MINUTE },
  ],
  now: NOW,
  ...change,
});

// Tests share a database, so each one uses a job name of its own, and room for all of them.
const claimOf = (name: string, change: Partial<Claim> = {}): Claim => ({
  names: [name],
  fitsMs: 10 * MINUTE,
  maxRunning: 1_000,
  now: NOW,
  anyDueBefore: 0,
  ...change,
});

const held = (claimed: Effect.Effect<Option.Option<Held>>): Effect.Effect<Held> =>
  Effect.flatMap(claimed, (found) =>
    Option.isSome(found) ? Effect.succeed(found.value) : Effect.die(new Error("Nothing due")),
  );

const runWith =
  (services: () => Layer.Layer<JobStore>) =>
  <A>(program: (store: JobStoreContract) => Effect.Effect<A>): Promise<A> =>
    Effect.runPromise(Effect.provide(JobStore.use(program), services()));

// A way past the store, to see what the database itself refuses and keeps.
export interface PlainSql {
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // How this database writes a time and a runner.
  readonly now: string;
  readonly runner: string;
}

// With the values that go with each status, so that only the status itself can be wrong.
const valuesFor = (status: JobStatus, { now, runner }: PlainSql): string => {
  const isEnded = status === "done" || status === "failed";

  return [
    ...(status === "running" ? [runner, now] : ["NULL", "NULL"]),
    status === "failed" ? "'x'" : "NULL",
    isEnded ? now : "NULL",
  ].join(", ");
};

const takesNew = (plain: PlainSql, status: JobStatus): Promise<boolean> =>
  plain
    .run(
      `INSERT INTO jobs (id, name, cause, input, run_after, created_at, status,
         runner, lease_until, failure, finished_at)
       VALUES ('${newPublicId()}', 'plain', '${status}', '{}', ${plain.now}, ${plain.now},
         '${status}', ${valuesFor(status, plain)})`,
    )
    .then(
      () => true,
      () => false,
    );

// `services` is read late, because a real database is opened in beforeAll. `plain` is null where no
// database holds the moves.
export const jobStoreContract = (services: () => Layer.Layer<JobStore>, plain: PlainSql | null) =>
  describe("job store", () => {
    const run = runWith(services);

    it("gives a job to one of many runners at once, and never more jobs than may run", async () => {
      const [one, many] = [crypto.randomUUID(), crypto.randomUUID()];

      await run((store) => store.add([job(one)]));

      const race = (name: string, change: Partial<Claim> = {}) =>
        Promise.all(
          Array.from({ length: 8 }, () => run((store) => store.claim(claimOf(name, change)))),
        );

      expect((await race(one)).filter(Option.isSome)).toHaveLength(1);

      // A time when no job of another test runs.
      const later = NOW + 365 * 24 * 60 * MINUTE;

      await run((store) => store.add(Array.from({ length: 8 }, () => job(many))));
      expect((await race(many, { maxRunning: 3, now: later })).filter(Option.isSome)).toHaveLength(
        3,
      );
    });

    it("hands each step the outputs before it, and forgets the data at the end", async () => {
      const name = crypto.randomUUID();
      const added = job(name);

      const seen = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([added]);
          const first = yield* held(store.claim(claimOf(name)));
          const during = yield* store.find(added.id);

          yield* store.record(first, { to: "next", output: '{"text":"Hi"}' }, NOW);
          const second = yield* held(store.claim(claimOf(name)));

          yield* store.record(second, { to: "done" }, NOW);

          return { first, during, second, after: yield* store.find(added.id) };
        }),
      );

      const { id, input } = added;

      expect(seen.first).toMatchObject({ id, name, input, step: "ask", isLast: false, tries: 1 });
      expect(seen.first).toMatchObject({ timeoutMs: MINUTE, firstTriedAt: NOW, made: new Map() });
      expect(seen.second).toMatchObject({ step: "save", isLast: true, tries: 1 });
      expect(seen.second.made).toEqual(new Map([["ask", '{"text":"Hi"}']]));
      expect(Option.getOrNull(seen.during)).toEqual({
        id,
        status: "running",
        step: "ask",
        failure: null,
      });
      expect(Option.getOrNull(seen.after)).toEqual({
        id,
        status: "done",
        step: null,
        failure: null,
      });
    });

    it("waits until a retry is due, and leaves alone what does not fit or is not known", async () => {
      const name = crypto.randomUUID();

      const claims = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([job(name)]);
          const first = yield* held(store.claim(claimOf(name)));

          yield* store.record(first, { to: "retry", at: NOW + MINUTE }, NOW);

          const due = { now: NOW + MINUTE };

          return [
            yield* store.claim(claimOf(name, { now: NOW + MINUTE - 1 })),
            yield* store.claim(claimOf(name, { ...due, fitsMs: MINUTE - 1 })),
            yield* store.claim(claimOf("another_job", due)),
            yield* store.claim(claimOf(name, due)),
          ];
        }),
      );

      expect(claims.slice(0, 3).every(Option.isNone)).toBe(true);
      expect(Option.getOrNull(claims[3] ?? Option.none())).toMatchObject({
        tries: 2,
        firstTriedAt: NOW,
      });
    });

    it("hands out a job that nobody knows only when it was due long ago", async () => {
      // Before the jobs of all other tests.
      const due = 1_000;
      const added = job(crypto.randomUUID(), { now: due });

      const [early, late] = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([added]);

          return [
            yield* store.claim(claimOf("another_job", { anyDueBefore: due })),
            yield* store.claim(claimOf("another_job", { anyDueBefore: due + 1 })),
          ];
        }),
      );

      expect(early).toEqual(Option.none());
      expect(Option.getOrNull(late ?? Option.none())?.id).toBe(added.id);
    });

    it("takes a job back from a runner that did not start it, and counts no try", async () => {
      const name = crypto.randomUUID();

      const [early, again] = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([job(name)]);
          const first = yield* held(store.claim(claimOf(name)));

          yield* store.record(first, { to: "back", at: NOW + MINUTE }, NOW);

          return [
            yield* store.claim(claimOf(name, { now: NOW + MINUTE - 1 })),
            yield* store.claim(claimOf(name, { now: NOW + MINUTE })),
          ];
        }),
      );

      expect(early).toEqual(Option.none());
      // The 23 hours still count from the first claim, so a job never goes back and forth for ever.
      expect(Option.getOrNull(again ?? Option.none())).toMatchObject({
        tries: 1,
        firstTriedAt: NOW,
      });
    });

    it("lets another runner take over after the lease, and then ignores the first one", async () => {
      const name = crypto.randomUUID();
      const added = job(name);

      const seen = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([added]);
          const silent = yield* held(store.claim(claimOf(name)));
          const early = yield* store.claim(claimOf(name, { now: NOW + LEASE - 1 }));
          const taken = yield* held(store.claim(claimOf(name, { now: NOW + LEASE })));

          const late = yield* store.record(silent, { to: "failed", failure: "late" }, NOW + LEASE);

          return {
            early,
            late,
            tries: taken.tries,
            after: yield* store.find(added.id),
            made: yield* store.record(taken, { to: "next", output: "1" }, NOW + LEASE),
          };
        }),
      );

      expect(seen).toMatchObject({ early: Option.none(), late: false, tries: 2, made: true });
      expect(Option.getOrNull(seen.after)?.status).toBe("running");
    });

    it("can always hand out a job whose runners all went silent", async () => {
      const name = crypto.randomUUID();

      const tries = await run((store) =>
        Effect.andThen(
          store.add([job(name)]),
          Effect.forEach(Array.from({ length: 11 }).keys(), (turn) =>
            Effect.map(
              held(store.claim(claimOf(name, { now: NOW + turn * LEASE }))),
              (found) => found.tries,
            ),
          ),
        ),
      );

      expect(tries).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9]);
    });

    it("takes the same job again at any time, and changes nothing", async () => {
      const name = crypto.randomUUID();
      const [added, other] = [job(name), job(name, { now: NOW + 1 })];

      await Promise.all(
        Array.from({ length: 8 }, () => run((store) => store.add([added, added, other]))),
      );

      const seen = await run((store) =>
        Effect.gen(function* () {
          const first = yield* held(store.claim(claimOf(name)));

          yield* store.record(first, { to: "next", output: "1" }, NOW);
          yield* store.add([added]);

          const second = yield* held(store.claim(claimOf(name)));
          const last = yield* held(store.claim(claimOf(name, { now: NOW + 1 })));

          return [second, last].map(({ id, step, tries }) => ({ id, step, tries }));
        }),
      );

      expect(seen).toEqual([
        { id: added.id, step: "save", tries: 1 },
        { id: other.id, step: "ask", tries: 1 },
      ]);
    });

    it("starts a job once for each cause, and purges only what ended", async () => {
      const name = crypto.randomUUID();
      const [first, again, open] = [job(name), job(name), job(name, { now: NOW + 1 })];

      const seen = await run((store) =>
        Effect.gen(function* () {
          yield* store.add([first, { ...again, cause: first.cause }, open]);
          const taken = yield* held(store.claim(claimOf(name)));

          yield* store.record(taken, { to: "failed", failure: "gone" }, NOW);
          yield* store.purge(NOW);
          const kept = yield* store.find(first.id);

          yield* store.purge(NOW + 1);

          return [
            kept,
            yield* store.find(first.id),
            yield* store.find(again.id),
            yield* store.find(open.id),
          ].map((found) => Option.getOrNull(found)?.failure);
        }),
      );

      expect(seen).toEqual(["gone", undefined, undefined, null]);
    });

    if (plain === null) {
      return;
    }

    it("has a database that takes a new job only as waiting", async () => {
      const allowed = await Effect.runPromise(
        Effect.filter(JobStatus.literals, (status) =>
          Effect.promise(() => takesNew(plain, status)),
        ),
      );

      expect(allowed).toEqual(["waiting"]);
    });

    it("has a database that refuses every other move", async () => {
      const statuses = JobStatus.literals;

      // The shortest way to each status.
      const ways: Record<JobStatus, ReadonlyArray<JobStatus>> = {
        waiting: [],
        running: ["running"],
        done: ["running", "done"],
        failed: ["running", "failed"],
      };

      const isAllowed = (from: JobStatus, to: JobStatus) =>
        Effect.gen(function* () {
          const added = job(crypto.randomUUID());

          const move = (status: JobStatus) =>
            Effect.tryPromise(() =>
              plain.run(
                `UPDATE jobs SET status = '${status}', (runner, lease_until, failure, finished_at)
                   = (${valuesFor(status, plain)}) WHERE id = '${added.id}'`,
              ),
            );

          yield* JobStore.use((store) => store.add([added]));
          yield* Effect.forEach(ways[from], move);

          return Exit.isSuccess(yield* Effect.exit(move(to)));
        });

      // One after another, because not every local database can answer several failures at once.
      const allowed = await Effect.runPromise(
        Effect.forEach(statuses, (from) =>
          Effect.map(
            Effect.filter(statuses, (to) => isAllowed(from, to)),
            (to) => [from, to] as const,
          ),
        ).pipe(Effect.provide(services())),
      );

      expect(Object.fromEntries(allowed)).toEqual(
        Object.fromEntries(
          statuses.map((from) => [from, statuses.filter((to) => JOB_MOVES[from].includes(to))]),
        ),
      );
    });
  });
