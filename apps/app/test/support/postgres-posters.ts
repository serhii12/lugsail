import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { oneStep } from "../../src/server/foundation/postgres.ts";
import { firstPoster, newPoster, Poster, PosterStore } from "./posters.ts";

export const POSTERS_TABLE = [
  `CREATE TABLE posters (
     id text PRIMARY KEY,
     request_key uuid NOT NULL UNIQUE,
     item text NOT NULL,
     quantity integer NOT NULL,
     print_key uuid NOT NULL,
     print_started boolean NOT NULL DEFAULT false,
     print_id text
   )`,
  "GRANT SELECT, INSERT, UPDATE ON posters TO lugsail_app",
];

const decodePosters = Schema.decodeUnknownEffect(Schema.Array(Poster));
const decodeCount = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ n: Schema.Int })]));

export const postgresPosterStore: Layer.Layer<PosterStore, never, SqlClient> = Layer.effect(
  PosterStore,
)(
  Effect.map(SqlClient, (sql) => ({
    place: (key, item) =>
      Effect.suspend(() => {
        const { id, printKey } = newPoster(item);

        return oneStep(sql, [
          sql`INSERT INTO posters (id, request_key, item, quantity, print_key)
              VALUES (${id}, ${key}, ${item.item}, ${item.quantity}, ${printKey})
              ON CONFLICT (request_key) DO NOTHING`,
          sql`SELECT id, item, quantity, print_key AS "printKey", print_id AS "printId"
              FROM posters
              WHERE request_key = ${key} AND item = ${item.item} AND quantity = ${item.quantity}`,
        ]);
      }).pipe(
        Effect.flatMap(([, rows]) => decodePosters(rows)),
        Effect.orDie,
        Effect.flatMap(([poster]) => firstPoster(poster)),
      ),

    startPrint: (id) =>
      oneStep(sql, [
        sql`UPDATE posters SET print_started = true WHERE id = ${id} AND NOT print_started
            RETURNING id`,
      ]).pipe(
        Effect.map(([rows]) => rows?.length === 1),
        Effect.orDie,
      ),

    savePrint: (id, printId) =>
      oneStep(sql, [sql`UPDATE posters SET print_id = ${printId} WHERE id = ${id}`]).pipe(
        Effect.asVoid,
        Effect.orDie,
      ),

    count: sql`SELECT count(*)::int AS n FROM posters`.pipe(
      Effect.flatMap(decodeCount),
      Effect.map(([{ n }]) => n),
      Effect.orDie,
    ),
  })),
);
