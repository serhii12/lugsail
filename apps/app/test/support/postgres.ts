import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";

import { withConnection } from "../../database/postgres/connect.ts";
import { cloneMigratedTemplate, dropDatabase } from "../../database/postgres/local-databases.ts";
import { appUrl, ownerUrl, superuserUrl } from "../../database/postgres/local.ts";

export const createPostgres = async () => {
  const name = `lugsail_test_${randomUUID().replaceAll("-", "")}`;

  await cloneMigratedTemplate(name);

  return {
    app: appUrl(name),
    owner: ownerUrl(name),
    superuser: superuserUrl(name),
    dispose: () => dropDatabase(name),
  };
};

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

// A table with no scope column says why in its comment: COMMENT ON TABLE x IS 'No scope: ...'.
export const tablesWithoutScope = (url: string): Promise<ReadonlyArray<string>> =>
  withConnection(url, (sql) =>
    Effect.map(
      sql`SELECT c.relname AS name
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND c.relname <> 'schema_migrations'
            AND coalesce(obj_description(c.oid, 'pg_class'), '') !~ '^No scope: \\S'
            AND NOT EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.oid AND NOT a.attisdropped
                AND a.attname IN ('tenant_id', 'owner_id', 'user_id'))
          ORDER BY c.relname`,
      (rows) => decodeNames(rows).map(({ name }) => name),
    ),
  );
