import { Effect, Layer, Option, Schema } from "effect";

import type { D1OneByOne, D1Sent } from "../../../../foundation/d1.ts";
import { PublicId } from "../../../../foundation/ids.ts";
import { JobStatus, JobView } from "../../jobs.ts";
import {
  type Claim,
  type Held,
  JobStore,
  type JobStoreContract,
  type NewJob,
  type Seen,
} from "../../store.ts";
import { changeFor, LEASE_MARGIN_MS, madeFrom } from "../moves.ts";

const HeldRow = Schema.Struct({
  id: PublicId,
  name: Schema.String,
  runner: Schema.String,
  input: Schema.String,
  step: Schema.String,
  timeoutMs: Schema.Number,
  isLast: Schema.BooleanFromBit,
  tries: Schema.Number,
  firstTriedAt: Schema.Number,
});

const decodeHeld = Schema.decodeUnknownEffect(Schema.Array(HeldRow));

const decodeView = Schema.decodeUnknownEffect(JobView);

const decodeLooked = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: PublicId,
      name: Schema.String,
      status: JobStatus,
      held: Schema.BooleanFromBit,
      step: Schema.String,
      failedAt: Schema.NullOr(Schema.Number),
      firstTriedAt: Schema.NullOr(Schema.Number),
    }),
  ),
);

const decodeOutputs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String, output: Schema.String })),
);

// Finds the row that a change wrote. Write each value as a plain `?`, because the numbers are taken.
export interface Change {
  readonly find: string;
  readonly values: ReadonlyArray<string | number>;
}

const ALWAYS: Change = { find: "SELECT 1", values: [] };

export const insertJob = (
  db: D1Database,
  { id, name, cause, input, steps, now }: NewJob,
  { find, values }: Change,
): ReadonlyArray<D1PreparedStatement> => [
  db
    .prepare(
      `INSERT INTO jobs (id, name, cause, input, run_after, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE EXISTS (${find})
       ON CONFLICT DO NOTHING`,
    )
    .bind(id, name, cause, input, now, ...values),
  db
    .prepare(
      `INSERT INTO job_steps (job_id, position, name, timeout_ms)
       SELECT ?1, key, value ->> 'name', value ->> 'timeoutMs' FROM json_each(?2)
       WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ?1)
       ON CONFLICT DO NOTHING`,
    )
    .bind(id, JSON.stringify(steps)),
];

const takeDue = (
  db: D1Database,
  runner: string,
  { names, fitsMs, maxRunning, now, anyDueBefore }: Claim,
): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE jobs SET status = 'running', runner = ?1, lease_until = ?2 + ?3 + (
         SELECT timeout_ms FROM job_steps WHERE job_id = jobs.id AND position = jobs.step)
       WHERE id = (
         SELECT due.id FROM jobs due
         JOIN job_steps s ON s.job_id = due.id AND s.position = due.step
         WHERE ((due.status = 'waiting' AND due.run_after <= ?2)
             OR (due.status = 'running' AND due.lease_until <= ?2))
           AND due.held = 0
           AND (due.name IN (SELECT value FROM json_each(?4)) OR due.run_after < ?7)
           AND s.timeout_ms <= ?5
           AND ?6 > (
             SELECT count(*) FROM jobs WHERE status = 'running' AND lease_until > ?2)
         ORDER BY due.run_after LIMIT 1)`,
    )
    .bind(runner, now, LEASE_MARGIN_MS, JSON.stringify(names), fitsMs, maxRunning, anyDueBefore);

// D1 runs one batch at a time, so each statement sees what the ones before it wrote.
const claimJob =
  (db: D1Database): JobStoreContract["claim"] =>
  (claim) =>
    // The ID is made when the effect runs, so running the same effect again is a new claim.
    Effect.suspend(() => {
      const runner = crypto.randomUUID();

      return Effect.promise(() =>
        db.batch([
          takeDue(db, runner, claim),
          db
            .prepare(
              `UPDATE job_steps SET tries = min(tries + 1, 9),
                 first_tried_at = coalesce(first_tried_at, ?2)
               WHERE (job_id, position) = (SELECT id, step FROM jobs WHERE runner = ?1)`,
            )
            .bind(runner, claim.now),
          db
            .prepare(
              `SELECT j.id, j.name, j.runner, j.input, s.name AS step, s.timeout_ms AS timeoutMs,
                      NOT EXISTS (SELECT 1 FROM job_steps
                        WHERE job_id = j.id AND position > j.step) AS isLast,
                      s.tries, s.first_tried_at AS firstTriedAt
               FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
               WHERE j.runner = ?1`,
            )
            .bind(runner),
          db
            .prepare(
              `SELECT s.name, s.output FROM jobs j
               JOIN job_steps s ON s.job_id = j.id AND s.position < j.step
               WHERE j.runner = ?1 ORDER BY s.position`,
            )
            .bind(runner),
        ]),
      ).pipe(
        Effect.flatMap((results) =>
          Effect.all([decodeHeld(results[2]?.results), decodeOutputs(results[3]?.results)]),
        ),
        Effect.map(([[held], made]) =>
          Option.map(Option.fromNullishOr(held), (row): Held => ({ ...row, made: madeFrom(made) })),
        ),
        Effect.orDie,
        Effect.withSpan("d1.jobs.claim"),
      );
    });

const recordMove =
  (db: D1Database): JobStoreContract["record"] =>
  ({ id, runner, step }, move, now) => {
    const { status, ahead, runAfter, uncounted, output, failure, finishedAt } = changeFor(
      move,
      now,
    );

    return Effect.promise(() =>
      db.batch([
        // First, while the job still names its runner.
        db
          .prepare(
            `UPDATE job_steps SET tries = tries - CASE WHEN name = ?4 THEN ?6 ELSE 0 END, output = CASE
               WHEN ?3 = 'done' THEN 'null'
               WHEN name = ?4 THEN coalesce(?5, output)
               ELSE output END
             WHERE job_id = (SELECT id FROM jobs WHERE id = ?1 AND runner = ?2)`,
          )
          .bind(id, runner, status, step, output, uncounted),
        db
          .prepare(
            `UPDATE jobs SET status = ?3, step = step + ?4, run_after = coalesce(?5, run_after),
               runner = NULL, lease_until = NULL, failure = ?6, finished_at = ?7,
               held = CASE WHEN ?3 = 'done' THEN 0 ELSE held END,
               input = CASE WHEN ?3 = 'done' THEN '{}' ELSE input END
             WHERE id = ?1 AND runner = ?2`,
          )
          .bind(id, runner, status, ahead, runAfter, failure, finishedAt),
      ]),
    ).pipe(
      Effect.map((results) => (results[1]?.meta.changes ?? 0) > 0),
      Effect.withSpan("d1.jobs.record"),
    );
  };

// REST has no null.
const orNone = (time: number | null): number | "" => time ?? "";

// Two statements, and neither needs the other to be in one transaction, so any way to the database may send
// them. After the first alone, the job is still failed and no runner takes it. The second moves only a job
// whose step the first one reset, and a refund between the two stops it.
export const againStatements = <Statement extends D1Sent>(
  db: D1OneByOne<Statement>,
  { id, step, firstTriedAt, failedAt, window }: Seen,
  now: number,
): readonly [reset: Statement, move: Statement] => {
  const kept = orNone(window === "kept" ? firstTriedAt : null);

  return [
    db
      .prepare(
        `UPDATE job_steps SET tries = 0, first_tried_at = CAST(nullif(?4, '') AS INTEGER)
         WHERE job_id = ?1 AND name = ?2 AND first_tried_at IS CAST(nullif(?3, '') AS INTEGER)
           AND position = (
             SELECT step FROM jobs WHERE id = ?1 AND status = 'failed' AND held = 0
               AND finished_at IS CAST(nullif(?5, '') AS INTEGER))`,
      )
      .bind(id, step, orNone(firstTriedAt), kept, orNone(failedAt)),
    db
      .prepare(
        `UPDATE jobs SET status = 'waiting', run_after = CAST(?4 AS INTEGER), failure = NULL,
           finished_at = NULL
         WHERE id = ?1 AND status = 'failed' AND held = 0
           AND finished_at IS CAST(nullif(?5, '') AS INTEGER) AND EXISTS (
           SELECT 1 FROM job_steps
           WHERE job_id = ?1 AND position = jobs.step AND name = ?2 AND tries = 0
             AND first_tried_at IS CAST(nullif(?3, '') AS INTEGER))`,
      )
      .bind(id, step, kept, now, orNone(failedAt)),
  ];
};

const look =
  (db: D1OneByOne): JobStoreContract["look"] =>
  (id) =>
    Effect.promise(() =>
      db
        .prepare(
          `SELECT j.id, j.name, j.status, j.held, s.name AS step,
                  CASE WHEN j.status = 'failed' THEN j.finished_at END AS failedAt,
                  s.first_tried_at AS firstTriedAt
           FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
           WHERE j.id = ?1`,
        )
        .bind(id)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodeLooked(results)),
      Effect.map(([looked]) => Option.fromNullishOr(looked)),
      Effect.orDie,
      Effect.withSpan("d1.jobs.look"),
    );

const isChanged = (statement: D1Sent): Effect.Effect<boolean> =>
  Effect.map(
    Effect.promise(() => statement.all()),
    ({ meta }) => meta.changes > 0,
  );

// For a person in a terminal. Every other method of the store dies, and sends nothing.
export const d1JobOperator = (db: D1OneByOne): Layer.Layer<JobStore> =>
  Layer.mock(JobStore)({
    look: look(db),

    // The second one goes out only after the first one changed the step.
    runAgain: (seen, now) => {
      const [reset, move] = againStatements(db, seen, now);

      return isChanged(reset).pipe(
        Effect.flatMap((isReset) => (isReset ? isChanged(move) : Effect.succeed(false))),
        Effect.withSpan("d1.jobs.run_again"),
      );
    },
  });

export const d1JobStore = (db: D1Database): Layer.Layer<JobStore> =>
  Layer.succeed(JobStore)({
    add: (jobs) =>
      Effect.promise(() => db.batch(jobs.flatMap((job) => insertJob(db, job, ALWAYS)))).pipe(
        Effect.asVoid,
        Effect.withSpan("d1.jobs.add"),
      ),

    find: (id) =>
      Effect.promise(() =>
        db
          .prepare(
            `SELECT j.id, j.status, j.failure,
                    CASE WHEN j.status <> 'done' THEN s.name END AS step
             FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
             WHERE j.id = ?1`,
          )
          .bind(id)
          .first(),
      ).pipe(
        Effect.flatMap((row) =>
          row === null ? Effect.succeed(Option.none()) : Effect.map(decodeView(row), Option.some),
        ),
        Effect.orDie,
        Effect.withSpan("d1.jobs.find"),
      ),

    claim: claimJob(db),

    record: recordMove(db),

    look: look(db),

    runAgain: (seen, now) =>
      Effect.promise(() => db.batch([...againStatements(db, seen, now)])).pipe(
        Effect.map((results) => (results[1]?.meta.changes ?? 0) > 0),
        Effect.withSpan("d1.jobs.run_again"),
      ),

    purge: (endedBefore) =>
      Effect.promise(() =>
        db.prepare("DELETE FROM jobs WHERE finished_at < ?1").bind(endedBefore).run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.jobs.purge")),
  });
