import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { PublicId } from "../../../../foundation/ids.ts";
import { oneStep, timestamp } from "../../../../foundation/postgres.ts";
import { JobStatus, JobView } from "../../jobs.ts";
import { type Held, JobStore, type JobStoreContract, type NewJob } from "../../store.ts";
import { changeFor, LEASE_MARGIN_MS, madeFrom } from "../moves.ts";

// Any number that no other lock of the app uses.
const CLAIM_LOCK = 7_301_608;

// The same for the next job of a series.
export const SERIES_LOCK = 7301609;

const HeldRow = Schema.Struct({
  id: PublicId,
  name: Schema.String,
  runner: Schema.String,
  input: Schema.String,
  step: Schema.String,
  timeoutMs: Schema.Number,
  isLast: Schema.Boolean,
  tries: Schema.Number,
  firstTriedAt: Schema.Number,
});

const decodeHeld = Schema.decodeUnknownEffect(Schema.Array(HeldRow));

const decodeViews = Schema.decodeUnknownEffect(Schema.Array(JobView));

const decodeLooked = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: PublicId,
      name: Schema.String,
      status: JobStatus,
      held: Schema.Boolean,
      step: Schema.String,
      failedAt: Schema.NullOr(Schema.Number),
      firstTriedAt: Schema.NullOr(Schema.Number),
    }),
  ),
);

const decodeOutputs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String, output: Schema.String })),
);

const optional = (milliseconds: number | null) =>
  milliseconds === null ? null : timestamp(milliseconds);

// One statement, so there is never a job without its steps. `causedBy` finds a row, or nothing is added.
export const insertJob = (
  sql: SqlClient,
  { id, name, cause, input, steps, now }: NewJob,
  causedBy: Statement<object>,
): Statement<object> =>
  sql`WITH added AS (
        INSERT INTO jobs (id, name, cause, input, run_after, created_at)
        SELECT ${id}, ${name}, ${cause}, ${input}, ${timestamp(now)}::timestamptz,
               ${timestamp(now)}::timestamptz
        WHERE EXISTS (${causedBy})
        ON CONFLICT DO NOTHING RETURNING id)
      INSERT INTO job_steps (job_id, position, name, timeout_ms)
      SELECT added.id, step.place - 1, step.item ->> 'name', (step.item ->> 'timeoutMs')::integer
      FROM added, jsonb_array_elements(${JSON.stringify(steps)}::text::jsonb)
        WITH ORDINALITY AS step (item, place)`;

const claimJob =
  (sql: SqlClient): JobStoreContract["claim"] =>
  ({ names, fitsMs, maxRunning, now, anyDueBefore }) =>
    // The ID is made when the effect runs, so running the same effect again is a new claim.
    Effect.suspend(() => {
      const runner = crypto.randomUUID();
      const at = timestamp(now);

      return oneStep(sql, [
        // Until the end of this short transaction. Without it, two runners would both count the same
        // free places.
        sql`SELECT pg_advisory_xact_lock(${CLAIM_LOCK})`,
        // Skips a job whose result is just being recorded.
        sql`UPDATE jobs SET status = 'running', runner = ${runner}, lease_until =
              ${at}::timestamptz + make_interval(secs => (${LEASE_MARGIN_MS} + (
                SELECT timeout_ms FROM job_steps
                WHERE job_id = jobs.id AND position = jobs.step)) / 1000.0)
            WHERE id = (
              SELECT due.id FROM jobs due
              JOIN job_steps s ON s.job_id = due.id AND s.position = due.step
              WHERE ((due.status = 'waiting' AND due.run_after <= ${at})
                  OR (due.status = 'running' AND due.lease_until <= ${at}))
                AND NOT due.held
                AND (due.name = ANY (string_to_array(${names.join(" ")}, ' '))
                  OR due.run_after < ${timestamp(anyDueBefore)})
                AND s.timeout_ms <= ${fitsMs}
                AND ${maxRunning} > (
                  SELECT count(*) FROM jobs WHERE status = 'running' AND lease_until > ${at})
              ORDER BY due.run_after LIMIT 1 FOR UPDATE OF due SKIP LOCKED)`,
        sql`UPDATE job_steps SET tries = least(tries + 1, 9),
              first_tried_at = coalesce(first_tried_at, ${at})
            FROM jobs
            WHERE jobs.runner = ${runner} AND job_id = jobs.id AND position = jobs.step`,
        sql`SELECT j.id, j.name, j.runner, j.input, s.name AS step, s.timeout_ms AS "timeoutMs",
                   NOT EXISTS (SELECT 1 FROM job_steps
                     WHERE job_id = j.id AND position > j.step) AS "isLast",
                   s.tries, (extract(epoch FROM s.first_tried_at) * 1000)::float8 AS "firstTriedAt"
            FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
            WHERE j.runner = ${runner}`,
        sql`SELECT s.name, s.output FROM jobs j
            JOIN job_steps s ON s.job_id = j.id AND s.position < j.step
            WHERE j.runner = ${runner} ORDER BY s.position`,
      ]).pipe(
        Effect.flatMap(([, , , found, made]) =>
          Effect.all([decodeHeld(found), decodeOutputs(made)]),
        ),
        Effect.map(([[held], made]) =>
          Option.map(Option.fromNullishOr(held), (row): Held => ({ ...row, made: madeFrom(made) })),
        ),
        Effect.orDie,
        Effect.withSpan("postgres.jobs.claim"),
      );
    });

const recordMove =
  (sql: SqlClient): JobStoreContract["record"] =>
  ({ id, runner, step }, move, now) => {
    const { status, ahead, runAfter, uncounted, output, failure, finishedAt } = changeFor(
      move,
      now,
    );

    return oneStep(sql, [
      sql`WITH moved AS (
            UPDATE jobs SET status = ${status}, step = step + ${ahead},
              run_after = coalesce(${optional(runAfter)}::timestamptz, run_after),
              runner = NULL, lease_until = NULL, failure = ${failure},
              finished_at = ${optional(finishedAt)}, held = held AND ${status !== "done"},
              input = CASE WHEN ${status} = 'done' THEN '{}' ELSE input END
            WHERE id = ${id} AND status = 'running' AND runner = ${runner}
            RETURNING id)
          UPDATE job_steps SET
            tries = tries - CASE WHEN job_steps.name = ${step} THEN ${uncounted}::integer ELSE 0 END,
            output = CASE
              WHEN ${status} = 'done' THEN 'null'
              WHEN job_steps.name = ${step} THEN coalesce(${output}, output)
              ELSE output END
          FROM moved WHERE job_id = moved.id RETURNING 1 AS moved`,
    ]).pipe(
      Effect.map(([rows = []]) => rows.length > 0),
      Effect.orDie,
      Effect.withSpan("postgres.jobs.record"),
    );
  };

const operator = (sql: SqlClient): Pick<JobStoreContract, "look" | "runAgain"> => ({
  look: (id) =>
    oneStep(sql, [
      sql`SELECT j.id, j.name, j.status, j.held, s.name AS step,
                 CASE WHEN j.status = 'failed'
                   THEN (extract(epoch FROM j.finished_at) * 1000)::float8 END AS "failedAt",
                 (extract(epoch FROM s.first_tried_at) * 1000)::float8 AS "firstTriedAt"
          FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
          WHERE j.id = ${id}`,
    ]).pipe(
      Effect.flatMap(([rows]) => decodeLooked(rows)),
      Effect.map(([looked]) => Option.fromNullishOr(looked)),
      Effect.orDie,
      Effect.withSpan("postgres.jobs.look"),
    ),

  runAgain: ({ id, step, firstTriedAt, failedAt, window }, now) =>
    oneStep(sql, [
      // Only the step that failed. After a wait for the job, Postgres reads its row again, so a refund or
      // another person who came first counts. The database counts finer than a millisecond, and nobody saw that.
      sql`WITH moved AS (
            UPDATE jobs SET status = 'waiting', run_after = ${timestamp(now)},
              failure = NULL, finished_at = NULL
            FROM job_steps s
            WHERE jobs.id = ${id} AND jobs.status = 'failed' AND NOT jobs.held
              AND date_trunc('milliseconds', jobs.finished_at)
                IS NOT DISTINCT FROM ${optional(failedAt)}::timestamptz
              AND s.job_id = jobs.id AND s.position = jobs.step AND s.name = ${step}
              AND date_trunc('milliseconds', s.first_tried_at)
                IS NOT DISTINCT FROM ${optional(firstTriedAt)}::timestamptz
            RETURNING jobs.id, jobs.step)
          UPDATE job_steps SET tries = 0,
            first_tried_at = CASE WHEN ${window === "kept"} THEN first_tried_at END
          FROM moved WHERE job_id = moved.id AND position = moved.step RETURNING 1 AS moved`,
    ]).pipe(
      Effect.map(([rows = []]) => rows.length > 0),
      Effect.orDie,
      Effect.withSpan("postgres.jobs.run_again"),
    ),
});

export const postgresJobStore: Layer.Layer<JobStore, never, SqlClient> = Layer.effect(JobStore)(
  Effect.map(SqlClient, (sql) => ({
    add: (jobs) =>
      oneStep(
        sql,
        jobs.map((job) => insertJob(sql, job, sql`SELECT 1`)),
      ).pipe(Effect.asVoid, Effect.orDie, Effect.withSpan("postgres.jobs.add")),

    find: (id) =>
      oneStep(sql, [
        sql`SELECT j.id, j.status, j.failure,
                   CASE WHEN j.status <> 'done' THEN s.name END AS step
            FROM jobs j JOIN job_steps s ON s.job_id = j.id AND s.position = j.step
            WHERE j.id = ${id}`,
      ]).pipe(
        Effect.flatMap(([rows]) => decodeViews(rows)),
        Effect.map(([view]) => Option.fromNullishOr(view)),
        Effect.orDie,
        Effect.withSpan("postgres.jobs.find"),
      ),

    claim: claimJob(sql),

    record: recordMove(sql),

    ...operator(sql),

    purge: (endedBefore) =>
      oneStep(sql, [sql`DELETE FROM jobs WHERE finished_at < ${timestamp(endedBefore)}`]).pipe(
        Effect.asVoid,
        Effect.orDie,
        Effect.withSpan("postgres.jobs.purge"),
      ),
  })),
);
