import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import { statementsOf } from "../sql-statements.ts";
import { withConnection } from "./connect.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations/postgres");

// Any fixed number. Every migration run takes the same lock.
const MIGRATION_LOCK = 7_301_514;

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
}

export const migrationFiles = (): ReadonlyArray<MigrationFile> =>
  readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), "utf8") }));

const checksumOf = (sql: string): string => createHash("sha256").update(sql).digest("hex");

const decodeApplied = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String, checksum: Schema.String })),
);

const readApplied = Effect.fnUntraced(function* (sql: SqlClient) {
  // Two runs at once: the second waits here until the first commits, then finds its rows.
  yield* sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`;
  // Set after the wait above. A migration that cannot get a table lock must fail, because every
  // request for that table queues behind it.
  yield* sql`SELECT set_config('lock_timeout', '5s', true)`;
  yield* sql`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

  const rows = yield* sql`SELECT name, checksum FROM schema_migrations`;
  const applied = yield* Effect.orDie(decodeApplied(rows));

  return new Map(applied.map(({ name, checksum }) => [name, checksum]));
});

const applyFile = Effect.fnUntraced(function* (sql: SqlClient, file: MigrationFile) {
  for (const { text } of statementsOf(file.sql)) {
    yield* sql.unsafe(text);
  }

  yield* sql`INSERT INTO schema_migrations (name, checksum)
             VALUES (${file.name}, ${checksumOf(file.sql)})`;
});

// Applies the new files in one transaction, so all of them apply or none does. Returns their
// names. Fails when a file that was applied before has changed.
export const migrate = (
  url: string,
  files: ReadonlyArray<MigrationFile>,
): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const applied = yield* readApplied(sql);
        const pending = files.filter(({ name }) => !applied.has(name));

        const changed = files.find(
          (file) => applied.has(file.name) && applied.get(file.name) !== checksumOf(file.sql),
        );

        if (changed !== undefined) {
          return yield* Effect.die(
            new Error(
              `${changed.name} changed after it was applied. Undo the edit, and put the change in a new file.`,
            ),
          );
        }

        yield* Effect.forEach(pending, (file) => applyFile(sql, file), { discard: true });

        return pending.map(({ name }) => name);
      }),
    ),
  );
