import { Effect, Layer, Schema } from "effect";

import { firstPoster, newPoster, Poster, PosterStore } from "./posters.ts";

export const POSTERS_TABLE = `CREATE TABLE posters ( -- allow: nobody signs in for a poster
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  item TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  print_key TEXT NOT NULL,
  print_started INTEGER NOT NULL DEFAULT 0 CHECK (print_started IN (0, 1)),
  print_id TEXT
) STRICT;`;

const decodePosters = Schema.decodeUnknownEffect(Schema.Array(Poster));

export const d1PosterStore = (db: D1Database): Layer.Layer<PosterStore> =>
  Layer.succeed(PosterStore)({
    place: (key, item) =>
      Effect.suspend(() => {
        const { id, printKey } = newPoster(item);

        return Effect.promise(() =>
          db.batch([
            db
              .prepare(
                `INSERT INTO posters (id, request_key, item, quantity, print_key)
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (request_key) DO NOTHING`,
              )
              .bind(id, key, item.item, item.quantity, printKey),
            db
              .prepare(
                `SELECT id, item, quantity, print_key AS printKey, print_id AS printId
                 FROM posters WHERE request_key = ?1 AND item = ?2 AND quantity = ?3`,
              )
              .bind(key, item.item, item.quantity),
          ]),
        );
      }).pipe(
        Effect.flatMap((results) => decodePosters(results[1]?.results)),
        Effect.orDie,
        Effect.flatMap(([poster]) => firstPoster(poster)),
      ),

    startPrint: (id) =>
      Effect.promise(() =>
        db
          .prepare("UPDATE posters SET print_started = 1 WHERE id = ?1 AND print_started = 0")
          .bind(id)
          .run(),
      ).pipe(Effect.map(({ meta }) => meta.changes === 1)),

    savePrint: (id, printId) =>
      Effect.promise(() =>
        db.prepare("UPDATE posters SET print_id = ?2 WHERE id = ?1").bind(id, printId).run(),
      ).pipe(Effect.asVoid),

    count: Effect.promise(() =>
      db.prepare("SELECT count(*) AS n FROM posters").first<number>("n"),
    ).pipe(Effect.map((n) => n ?? 0)),
  });
