import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import { byMigrationOrder, orderProblems } from "../migration-order.ts";
import { transactionProblems } from "../transaction-rules.ts";
import { withConnection } from "./connect.ts";

// Every migration grants to this role.
export const APP_ROLE = "lugsail_app";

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
    .toSorted(byMigrationOrder)
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), "utf8") }));

export const newestMigration = (): string => migrationFiles().at(-1)?.name ?? "";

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

const decodeId = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ id: Schema.String })]));

const transactionId = (sql: SqlClient) =>
  Effect.flatMap(sql`SELECT pg_current_xact_id()::text AS id`, (rows) =>
    Effect.orDie(decodeId(rows)),
  );

const applyFile = Effect.fnUntraced(function* (sql: SqlClient, file: MigrationFile) {
  const [before] = yield* transactionId(sql);

  // Postgres splits the file, not we. The driver sends one statement at a time, but EXECUTE takes
  // many, and it refuses COMMIT and the like.
  yield* sql`SELECT set_config('app.migration', ${file.sql}, true)`;
  yield* sql`DO $$ BEGIN EXECUTE current_setting('app.migration'); END $$`;

  const [after] = yield* transactionId(sql);

  if (after.id !== before.id) {
    return yield* Effect.die(
      new Error(
        `${file.name} ended the transaction, so a part of this run may be saved. Compare the database with schema_migrations before you run it again.`,
      ),
    );
  }

  return yield* sql`INSERT INTO schema_migrations (name, checksum)
             VALUES (${file.name}, ${checksumOf(file.sql)})`;
});

const problemsOf = (
  applied: ReadonlyMap<string, string>,
  files: ReadonlyArray<MigrationFile>,
  pending: ReadonlyArray<MigrationFile>,
): ReadonlyArray<string> => {
  const checksums = new Map(files.map(({ name, sql }) => [name, checksumOf(sql)]));

  const history = [...applied].flatMap(([name, checksum]) => {
    if (!checksums.has(name)) {
      return [`${name} was applied, but the file is gone. Put it back.`];
    }

    return checksums.get(name) === checksum
      ? []
      : [`${name} changed after it was applied. Undo the edit, and put the change in a new file.`];
  });

  return [
    ...history,
    ...orderProblems(
      [...applied.keys()],
      pending.map(({ name }) => name),
    ),
    ...pending.flatMap(({ name, sql }) =>
      transactionProblems(sql).map((problem) => `${name}: ${problem}`),
    ),
  ];
};

// Applies the new files in one transaction, so all of them apply or none does. Returns their
// names. Fails when an applied file changed or is gone, or a new one comes before it or cannot run
// that way.
export const migrate = (
  url: string,
  files: ReadonlyArray<MigrationFile>,
): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const applied = yield* readApplied(sql);

        // The app reads it to know whether it is ready.
        yield* sql`GRANT SELECT ON schema_migrations TO ${sql(APP_ROLE)}`;

        const pending = files.filter(({ name }) => !applied.has(name));

        const problems = problemsOf(applied, files, pending);

        if (problems.length > 0) {
          return yield* Effect.die(new Error(problems.join("\n")));
        }

        yield* Effect.forEach(pending, (file) => applyFile(sql, file), { discard: true });

        return pending.map(({ name }) => name);
      }),
    ),
  );
