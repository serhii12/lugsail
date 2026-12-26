// A real D1 database for store tests: Miniflare runs workerd's SQLite in process.
// Every migration in migrations/ is applied, so the tests check the real schema and SQL.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
