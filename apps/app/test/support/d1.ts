import { randomUUID } from "node:crypto";

import { Schema } from "effect";

import { openLocalD1 } from "../../database/d1/local.ts";
import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import type { FindKey } from "../contracts/once.ts";

export const createD1 = async () => {
  const database = await openLocalD1(randomUUID());

  await applyMigrations(database.db, migrationFiles());

  return database;
};

const KeyTables = Schema.Array(Schema.Struct({ name: Schema.String, isUnique: Schema.Int }));

export const findKeyIn =
  (db: D1Database): FindKey =>
  async (key) => {
    const { results } = await db
      .prepare(
        `SELECT m.name, EXISTS (
           SELECT 1 FROM pragma_index_list(m.name) i
           WHERE i."unique" = 1
             AND EXISTS (SELECT 1 FROM pragma_index_info(i.name) WHERE name = 'request_key')
             AND NOT EXISTS (SELECT 1 FROM pragma_index_info(i.name)
               WHERE coalesce(name, '') NOT IN ('user_id', 'request_key'))) AS isUnique
         FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'request_key'
         WHERE m.type = 'table' ORDER BY m.name`,
      )
      .all();

    const found = await Promise.all(
      Schema.decodeUnknownSync(KeyTables)(results).map(async ({ name, isUnique }) => ({
        table: name,
        rows:
          (await db
            .prepare(`SELECT count(*) AS n FROM "${name}" WHERE request_key = ?1`)
            .bind(key)
            .first<number>("n")) ?? 0,
        isUnique: isUnique === 1,
      })),
    );

    return found.filter(({ rows }) => rows > 0);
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
    table.scoped === 1 || /--[ \t]*allow:[ \t]*\S/u.test(table.sql) ? [] : [table.name],
  );
};
