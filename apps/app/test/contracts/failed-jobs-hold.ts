import { Effect, type Layer, Option } from "effect";
import { expect, it } from "vite-plus/test";

import type { MigrationFile } from "../../database/migration-files.ts";
import { statementsOf } from "../../database/sql-statements.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { claimOf, held } from "./job-store.ts";
import { moveTo, newJob, newOrder, NOW } from "./order-database.ts";

interface Tools {
  readonly files: ReadonlyArray<MigrationFile>;
  // As the role that runs the migrations.
  readonly run: (statement: string) => Promise<ReadonlyArray<object>>;
  // How this database writes false.
  readonly no: string;
}

// The second one has the statement again, for what the release before the first one still let go.
const FILES = ["0009_failed_jobs_hold.sql", "0010_jobs_run_again.sql"];

// A job of its own name, so that no claim takes the job of another test.
const ownJob = () => ({ ...newJob(), name: crypto.randomUUID() });

type OwnJob = ReturnType<typeof ownJob>;

const end = (job: OwnJob, to: "done" | "failed") =>
  JobStore.use((store) =>
    Effect.gen(function* () {
      const runner = yield* held(store.claim(claimOf(job.name, { now: NOW })));

      yield* store.record(runner, to === "done" ? { to } : { to, failure: "gone" }, NOW);
    }),
  );

const moveOrder = (id: PublicId, status: "paid" | "refunded" | "disputed", job: OwnJob | null) =>
  OrderStore.use((store) =>
    Effect.gen(function* () {
      const saved = Option.getOrThrow(yield* store.find(id));

      yield* store.move(saved, { ...moveTo(status), job }, NOW);
    }),
  );

export const failedJobsHoldContract = (
  services: () => Layer.Layer<OrderStore | JobStore>,
  { files, run, no }: Tools,
) => {
  const inStores = <A, E>(use: Effect.Effect<A, E, OrderStore | JobStore>) =>
    Effect.runPromise(Effect.provide(use, services()));

  // The job of a paid order ends, and then the order moves on.
  const jobOfOrder = async (ends: "done" | "failed", status: "paid" | "refunded" | "disputed") => {
    const order = newOrder();
    const job = ownJob();

    await inStores(
      Effect.gen(function* () {
        yield* OrderStore.use((store) =>
          Effect.andThen(store.open(order, NOW), store.attach(order.id, `cs_${order.id}`)),
        );
        yield* moveOrder(order.id, "paid", job);
        yield* end(job, ends);

        if (status !== "paid") {
          yield* moveOrder(order.id, status, null);
        }
      }),
    );

    return job.id;
  };

  const isHeld = async (id: PublicId) =>
    (await run(`SELECT 1 FROM jobs WHERE id = '${id}' AND held <> ${no}`)).length === 1;

  // The one that changes rows. A database need not take several statements at once.
  const statementIn = (file: string): string => {
    const found = statementsOf(files.find(({ name }) => name === file)?.sql ?? "").filter(
      ({ code }) => code.startsWith("UPDATE"),
    );

    expect(found).toHaveLength(1);

    const { text = "" } = found[0] ?? {};

    // Without the comments above it, which differ.
    return text.slice(text.indexOf("UPDATE jobs"));
  };

  it("is the same statement in both files", () => {
    expect(new Set(FILES.map(statementIn)).size).toBe(1);
  });

  it.each(FILES)(
    "holds the failed jobs, only when their order is not paid, in %s",
    async (file) => {
      const alone = ownJob();

      await inStores(
        Effect.andThen(
          JobStore.use((store) => store.add([alone])),
          end(alone, "failed"),
        ),
      );

      const jobs = {
        paid: await jobOfOrder("failed", "paid"),
        refunded: await jobOfOrder("failed", "refunded"),
        disputed: await jobOfOrder("failed", "disputed"),
        doneAndRefunded: await jobOfOrder("done", "refunded"),
        withNoOrder: alone.id,
      };

      const holds = async () =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(jobs).map(async ([name, id]) => [name, await isHeld(id)] as const),
          ),
        );

      const expected = {
        paid: false,
        refunded: true,
        disputed: true,
        doneAndRefunded: false,
        withNoOrder: false,
      };

      // What the stores of today do by themselves.
      expect(await holds()).toEqual(expected);

      // As the release before left them: no job that ended was on hold.
      const ids = Object.values(jobs).map((id) => `'${id}'`);

      await run(`UPDATE jobs SET held = ${no} WHERE id IN (${ids.join(", ")})`);
      expect(Object.values(await holds())).not.toContain(true);

      await run(statementIn(file));
      expect(await holds()).toEqual(expected);
    },
  );
};
