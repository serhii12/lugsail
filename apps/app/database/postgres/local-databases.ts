import { createHash } from "node:crypto";

import { Effect } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import { withConnection } from "./connect.ts";
import { ownerUrl } from "./local.ts";
import { migrate, migrationFiles } from "./migrations.ts";

const TEMPLATE_LOCK = 7_301_515;

const exists = (sql: SqlClient, name: string) =>
  Effect.map(sql`SELECT 1 FROM pg_database WHERE datname = ${name}`, (rows) => rows.length > 0);

const createIfMissing = Effect.fnUntraced(function* (sql: SqlClient, name: string) {
  if (!(yield* exists(sql, name))) {
    yield* sql`CREATE DATABASE ${sql(name)}`;
  }
});

export const dropDatabase = (name: string): Promise<void> =>
  withConnection(ownerUrl("postgres"), (sql) =>
    Effect.asVoid(sql`DROP DATABASE IF EXISTS ${sql(name)} WITH (FORCE)`),
  );

export const migratedDatabase = async (name: string): Promise<void> => {
  await withConnection(ownerUrl("postgres"), (sql) => createIfMissing(sql, name));
  await migrate(ownerUrl(name), migrationFiles());
};

// The template is built once for each set of migrations. The lock keeps test files that start
// together from building it twice, or cloning it half-built.
export const cloneMigratedTemplate = (clone: string): Promise<void> => {
  const files = migrationFiles();
  const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
  const template = `lugsail_template_${hash}`;

  return withConnection(ownerUrl("postgres"), (sql) =>
    Effect.gen(function* () {
      yield* sql`SELECT pg_advisory_lock(${TEMPLATE_LOCK})`;
      yield* createIfMissing(sql, template);
      yield* Effect.promise(() => migrate(ownerUrl(template), files));
      yield* sql`CREATE DATABASE ${sql(clone)} TEMPLATE ${sql(template)}`;
    }),
  );
};
