import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { byMigrationOrder, orderProblems } from "../migration-order.ts";
import { statementsOf } from "../sql-statements.ts";

export const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations/d1");

// The table and names that `cf d1 migrations apply` uses in production.
const TRACKING_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

export type MigrationFiles = Readonly<Record<string, string>>;

export const migrationFiles = (): MigrationFiles =>
  Object.fromEntries(
    readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .map((name) => [name, readFileSync(join(MIGRATIONS_DIR, name), "utf8")]),
  );

export const newestMigration = (): string =>
  Object.keys(migrationFiles()).toSorted(byMigrationOrder).at(-1) ?? "";

// One batch is one transaction, so all the new files apply or none does.
export const applyMigrations = async (
  db: D1Database,
  files: MigrationFiles,
): Promise<ReadonlyArray<string>> => {
  await db.prepare(TRACKING_TABLE).run();

  const recorded = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(recorded.results.map((row) => row.name));

  const pending = Object.entries(files)
    .filter(([name]) => !applied.has(name))
    .toSorted(([a], [b]) => byMigrationOrder(a, b));

  const problems = orderProblems(
    [...applied],
    pending.map(([name]) => name),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  if (pending.length > 0) {
    await db.batch(
      pending.flatMap(([name, sql]) => [
        ...statementsOf(sql).map(({ text }) => db.prepare(text)),
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?1)").bind(name),
      ]),
    );
  }

  return pending.map(([name]) => name);
};
