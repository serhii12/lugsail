import { join } from "node:path";

import { type MigrationFile, MIGRATIONS, migrationsOf } from "../migration-files.ts";
import { byNumber, runProblems } from "../migration-order.ts";
import { statementsOf } from "../sql-statements.ts";

export const MIGRATIONS_DIR = join(MIGRATIONS, "d1");

// The table and names that `cf d1 migrations apply` uses in production.
const TRACKING_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

export const migrationFiles = (): ReadonlyArray<MigrationFile> => migrationsOf("d1");

export const newestMigration = (): string => migrationFiles().at(-1)?.name ?? "";

// One batch is one transaction, so all the new files apply or none does.
export const applyMigrations = async (
  db: D1Database,
  files: ReadonlyArray<MigrationFile>,
): Promise<ReadonlyArray<string>> => {
  await db.prepare(TRACKING_TABLE).run();

  const recorded = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = recorded.results.map((row) => row.name);

  const problems = runProblems(
    applied,
    files.map(({ name }) => name),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  const pending = files
    .filter(({ name }) => !applied.includes(name))
    .toSorted((a, b) => byNumber(a.name, b.name));

  if (pending.length > 0) {
    await db.batch(
      pending.flatMap(({ name, sql }) => [
        ...statementsOf(sql).map(({ text }) => db.prepare(text)),
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?1)").bind(name),
      ]),
    );
  }

  return pending.map(({ name }) => name);
};
