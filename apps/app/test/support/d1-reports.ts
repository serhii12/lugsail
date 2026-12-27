import { Effect, Layer, Schema } from "effect";

import { startJob } from "../../src/server/business/jobs/start/d1.ts";
import { Report, ReportStore } from "./reports.ts";

export const REPORTS_TABLES = `CREATE TABLE reports ( -- allow: nobody signs in to order one
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL UNIQUE,
  body TEXT
) STRICT;
CREATE TABLE topics ( -- allow: the same for everyone
  name TEXT PRIMARY KEY CHECK (name <> 'nothing')
) STRICT;`;

const decodeReport = Schema.decodeUnknownEffect(Schema.NullOr(Report));

export const d1ReportStore = (db: D1Database): Layer.Layer<ReportStore> =>
  Layer.succeed(ReportStore)({
    order: ({ id, topic }, jobs) =>
      Effect.promise(() =>
        db.batch([
          db
            .prepare("INSERT INTO reports (id, topic) VALUES (?1, ?2) ON CONFLICT DO NOTHING")
            .bind(id, topic),
          ...jobs.flatMap((job) =>
            startJob(db, job, { find: "SELECT 1 FROM reports WHERE id = ?", values: [id] }),
          ),
          db.prepare("INSERT INTO topics (name) VALUES (?1) ON CONFLICT DO NOTHING").bind(topic),
        ]),
      ).pipe(Effect.asVoid),

    save: (id, body) =>
      Effect.promise(() =>
        db.prepare("UPDATE reports SET body = ?2 WHERE id = ?1").bind(id, body).run(),
      ).pipe(Effect.asVoid),

    find: (id) =>
      Effect.promise(() =>
        db.prepare("SELECT id, topic, body FROM reports WHERE id = ?1").bind(id).first(),
      ).pipe(Effect.flatMap(decodeReport), Effect.orDie),

    isListed: (topic) =>
      Effect.promise(() =>
        db.prepare("SELECT 1 FROM topics WHERE name = ?1").bind(topic).first(),
      ).pipe(Effect.map((row) => row !== null)),
  });
