// foundation: apply migration files where no migration tool runs: the e2e Worker and the
// D1 store tests. Production uses `cf d1 migrations apply`.
//
// Applied files are recorded in d1_migrations, the table and names the cf CLI and
// Wrangler use. So a database that already exists gets only the new files, the same as
// in production. All pending files and their records run in one batch: D1 runs a batch
// in order, as one transaction, so the whole set applies or none of it does.
//
// Comments are removed. Statements end with a semicolon at the end of a line.

const TRACKING_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const statementsOf = (sql: string): ReadonlyArray<string> =>
  sql.split(/;\s*$/mu).flatMap((chunk) => {
    const statement = chunk.replaceAll(/^\s*--.*$/gmu, "").trim();

    return statement === "" ? [] : [statement];
  });

// Keys are file paths. Files run in name order. Returns the names it applied.
export const applyMigrations = async (
  db: D1Database,
  files: Readonly<Record<string, string>>,
): Promise<ReadonlyArray<string>> => {
  await db.prepare(TRACKING_TABLE).run();

  const recorded = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
  const applied = new Set(recorded.results.map((row) => row.name));

  const pending = Object.entries(files)
    .map(([path, sql]) => ({ name: baseName(path), sql }))
    .filter((file) => !applied.has(file.name))
    .toSorted((a, b) => a.name.localeCompare(b.name));

  if (pending.length > 0) {
    await db.batch(
      pending.flatMap((file) => [
        ...statementsOf(file.sql).map((statement) => db.prepare(statement)),
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?1)").bind(file.name),
      ]),
    );
  }

  return pending.map((file) => file.name);
};
