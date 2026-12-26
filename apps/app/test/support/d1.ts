// A real D1 database for store tests: Miniflare runs workerd's SQLite in process.
// Every migration in migrations/ is applied, so the tests check the real schema and SQL.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";
import { Miniflare } from "miniflare";

import { applyMigrations } from "../../src/server/foundation/migrations.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations");

const migrationFiles = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .map((name) => [name, readFileSync(join(MIGRATIONS_DIR, name), "utf8")]),
  );

export const createD1 = async () => {
  // Miniflare 5 takes the same binding shapes as cloudflare.config.ts.
  const miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "d1-tests",
          compatibilityDate: "2026-12-17",
          env: { DB: { type: "d1", name: "lugsail-test-db" } },
        },
        legacy: {
          serviceWorkerScript:
            "addEventListener('fetch', (event) => event.respondWith(new Response(null, { status: 404 })));",
        },
      },
    ],
  });

  const db = await miniflare.getD1Database("DB");

  await applyMigrations(db, migrationFiles());

  return { db, dispose: () => miniflare.dispose() };
};

const TableScope = Schema.Struct({ name: Schema.String, sql: Schema.String, scoped: Schema.Int });

// SQLite keeps the CREATE TABLE text, so a table can carry its own `-- allow: <reason>`.
export const tablesWithoutScope = async (db: D1Database): Promise<ReadonlyArray<string>> => {
  const { results } = await db
    .prepare(
      `SELECT m.name, m.sql,
              EXISTS (SELECT 1 FROM pragma_table_info(m.name)
                      WHERE name IN ('tenant_id', 'owner_id', 'user_id')) AS scoped
       FROM sqlite_master m
       WHERE m.type = 'table' AND m.name <> 'd1_migrations'
         AND m.name NOT GLOB 'sqlite_*' AND m.name NOT GLOB '_cf_*'
       ORDER BY m.name`,
    )
    .all();

  return Schema.decodeUnknownSync(Schema.Array(TableScope))(results).flatMap((table) =>
    table.scoped === 1 || /--\s*allow:\s*\S/u.test(table.sql) ? [] : [table.name],
  );
};
