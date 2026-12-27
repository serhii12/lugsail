import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { startJob } from "../../src/server/business/jobs/start/postgres.ts";
import { oneStep } from "../../src/server/foundation/postgres.ts";
import { Report, ReportStore } from "./reports.ts";

export const REPORTS_TABLE = [
  `CREATE TABLE reports (
     id text PRIMARY KEY,
     topic text NOT NULL UNIQUE,
     body text
   )`,
  `CREATE TABLE topics (name text PRIMARY KEY CHECK (name <> 'nothing'))`,
  "GRANT SELECT, INSERT, UPDATE ON reports, topics TO lugsail_app",
];

const decodeReports = Schema.decodeUnknownEffect(Schema.Array(Report));

export const postgresReportStore: Layer.Layer<ReportStore, never, SqlClient> = Layer.effect(
  ReportStore,
)(
  Effect.map(SqlClient, (sql) => ({
    order: ({ id, topic }, jobs) =>
      oneStep(sql, [
        sql`INSERT INTO reports (id, topic) VALUES (${id}, ${topic}) ON CONFLICT DO NOTHING`,
        ...jobs.map((job) => startJob(sql, job, sql`SELECT 1 FROM reports WHERE id = ${id}`)),
        sql`INSERT INTO topics (name) VALUES (${topic}) ON CONFLICT DO NOTHING`,
      ]).pipe(Effect.asVoid, Effect.orDie),

    save: (id, body) =>
      oneStep(sql, [sql`UPDATE reports SET body = ${body} WHERE id = ${id}`]).pipe(
        Effect.asVoid,
        Effect.orDie,
      ),

    find: (id) =>
      sql`SELECT id, topic, body FROM reports WHERE id = ${id}`.pipe(
        Effect.flatMap(decodeReports),
        Effect.map(([report]) => report ?? null),
        Effect.orDie,
      ),

    isListed: (topic) =>
      sql`SELECT 1 FROM topics WHERE name = ${topic}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
  })),
);
