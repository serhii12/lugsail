import { Effect, Layer, Option } from "effect";

import type { PublicId } from "../../../../foundation/ids.ts";
import {
  type Claim,
  type Held,
  JobStore,
  type JobStoreContract,
  type NewJob,
} from "../../store.ts";
import { type Change, changeFor, HOLD_MOVES, LEASE_MARGIN_MS, stateOf } from "../moves.ts";

interface Row extends NewJob, Pick<Change, "status" | "failure" | "finishedAt"> {
  readonly step: number;
  readonly held: boolean;
  readonly runAfter: number;
  readonly runner: string | null;
  readonly leaseUntil: number;
  readonly tries: number;
  readonly firstTriedAt: number | null;
  readonly made: ReadonlyMap<string, string>;
}

export type JobRows = Map<PublicId, Row>;

export const insertJob = (rows: JobRows, job: NewJob): void => {
  const isKnown = [...rows.values()].some(
    ({ name, cause }) => name === job.name && cause === job.cause,
  );

  if (!isKnown) {
    rows.set(job.id, {
      ...job,
      status: "waiting",
      failure: null,
      finishedAt: null,
      step: 0,
      held: false,
      runAfter: job.now,
      runner: null,
      leaseUntil: 0,
      tries: 0,
      firstTriedAt: null,
      made: new Map(),
    });
  }
};

export const putOnHold = (rows: JobRows, id: PublicId, now: number): void => {
  const row = rows.get(id);

  if (row !== undefined && HOLD_MOVES[stateOf(row, now)]["put-on-hold"] !== undefined) {
    rows.set(id, { ...row, held: true });
  }
};

export const letGo = (rows: JobRows, id: PublicId, now: number): void => {
  const row = rows.get(id);

  if (row === undefined) {
    return;
  }

  const next = HOLD_MOVES[stateOf(row, now)]["let-go"];

  if (next === "waiting") {
    rows.set(id, {
      ...row,
      status: "waiting",
      held: false,
      runAfter: now,
      runner: null,
      tries: 0,
      firstTriedAt: null,
    });
  } else if (next !== undefined) {
    rows.set(id, { ...row, held: false });
  }
};

const limitOf = ({ steps, step }: Row): number => steps[step]?.timeoutMs ?? 0;

const findDue = (
  rows: JobRows,
  { names, fitsMs, maxRunning, now, anyDueBefore }: Claim,
): Row | undefined => {
  const running = [...rows.values()].filter(
    ({ status, leaseUntil }) => status === "running" && leaseUntil > now,
  );

  const due = [...rows.values()].filter(
    (row) =>
      HOLD_MOVES[stateOf(row, now)].claim !== undefined &&
      (names.includes(row.name) || row.runAfter < anyDueBefore) &&
      limitOf(row) <= fitsMs &&
      (row.status !== "waiting" || row.runAfter <= now),
  );

  return running.length < maxRunning
    ? due.toSorted((a, b) => a.runAfter - b.runAfter)[0]
    : undefined;
};

const claimJob =
  (rows: JobRows): JobStoreContract["claim"] =>
  (claim) =>
    Effect.sync(() => {
      const due = findDue(rows, claim);

      if (due === undefined) {
        return Option.none();
      }

      const runner = crypto.randomUUID();
      const tries = Math.min(due.tries + 1, 9);
      const firstTriedAt = due.firstTriedAt ?? claim.now;
      const timeoutMs = limitOf(due);
      const leaseUntil = claim.now + timeoutMs + LEASE_MARGIN_MS;

      rows.set(due.id, { ...due, status: "running", runner, leaseUntil, tries, firstTriedAt });

      return Option.some<Held>({
        id: due.id,
        name: due.name,
        runner,
        input: due.input,
        step: due.steps[due.step]?.name ?? "",
        timeoutMs,
        isLast: due.step === due.steps.length - 1,
        tries,
        firstTriedAt,
        made: due.made,
      });
    });

const recordMove =
  (rows: JobRows): JobStoreContract["record"] =>
  ({ id, runner, step }, move, now) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (row?.runner !== runner) {
        return false;
      }

      const { status, ahead, runAfter, uncounted, output, failure, finishedAt } = changeFor(
        move,
        now,
      );

      const isDone = status === "done";
      const isNext = ahead === 1;

      rows.set(id, {
        ...row,
        status,
        failure,
        finishedAt,
        held: row.held && !isDone,
        step: row.step + ahead,
        runAfter: runAfter ?? row.runAfter,
        runner: null,
        tries: isNext ? 0 : row.tries - uncounted,
        firstTriedAt: isNext ? null : row.firstTriedAt,
        input: isDone ? "{}" : row.input,
        made: isDone
          ? new Map()
          : new Map([...row.made, ...(output === null ? [] : [[step, output] as const])]),
      });

      return true;
    });

const operator = (rows: JobRows): Pick<JobStoreContract, "look" | "runAgain"> => ({
  look: (id) =>
    Effect.sync(() =>
      Option.map(
        Option.fromNullishOr(rows.get(id)),
        ({ name, status, held, steps, step, finishedAt, firstTriedAt }) => ({
          id,
          name,
          status,
          held,
          step: steps[step]?.name ?? "",
          failedAt: status === "failed" ? finishedAt : null,
          firstTriedAt,
        }),
      ),
    ),

  runAgain: ({ id, step, firstTriedAt, failedAt, window }, now) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (
        row === undefined ||
        HOLD_MOVES[stateOf(row, now)]["run-again"] === undefined ||
        row.steps[row.step]?.name !== step ||
        row.firstTriedAt !== firstTriedAt ||
        row.finishedAt !== failedAt
      ) {
        return false;
      }

      rows.set(id, {
        ...row,
        status: "waiting",
        failure: null,
        finishedAt: null,
        runAfter: now,
        tries: 0,
        firstTriedAt: window === "kept" ? firstTriedAt : null,
      });

      return true;
    }),
});

export const memoryJobStore = (rows: JobRows = new Map()): Layer.Layer<JobStore> =>
  Layer.succeed(JobStore)({
    add: (jobs) =>
      Effect.sync(() => {
        for (const job of jobs) {
          insertJob(rows, job);
        }
      }),

    find: (id) =>
      Effect.sync(() =>
        Option.map(Option.fromNullishOr(rows.get(id)), ({ status, failure, steps, step }) => ({
          id,
          status,
          step: status === "done" ? null : (steps[step]?.name ?? null),
          failure,
        })),
      ),

    claim: claimJob(rows),

    record: recordMove(rows),

    ...operator(rows),

    purge: (endedBefore) =>
      Effect.sync(() => {
        for (const [id, { finishedAt }] of rows) {
          if (finishedAt !== null && finishedAt < endedBefore) {
            rows.delete(id);
          }
        }
      }),
  });
