// Lets a deploy kit test the image with nothing but a superuser on an empty database. The app refuses
// such a role, so this makes the owner role and the app role there, as production has them.
import { randomBytes } from "node:crypto";

import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";

import type { MigrationFile } from "../../database/migration-files.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import { APP_ROLE, migrate } from "../../database/postgres/migrations.ts";

const decodeEmpty = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ isEmpty: Schema.Boolean })]),
);

// All three must hold. A real database has tables, and a server that is set up has the roles.
const isEmptyForSuperuser = (sql: SqlClient, roles: ReadonlyArray<string>) =>
  sql`SELECT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
        AND NOT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ${sql.in(roles)})
        AS "isEmpty"`.pipe(
    Effect.flatMap((rows) => Effect.orDie(decodeEmpty(rows))),
    Effect.map(([{ isEmpty }]) => isEmpty),
  );

const createRole = (sql: SqlClient, role: string, password: string) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SELECT set_config('smoke.role', ${role}, true), set_config('smoke.password', ${password}, true)`;
      yield* sql`DO $$ BEGIN EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L',
        current_setting('smoke.role'), current_setting('smoke.password')); END $$`;
    }),
  );

const urlAs = (url: string, role: string, password: string): string => {
  const changed = new URL(url);

  [changed.username, changed.password] = [role, password];

  return changed.href;
};

// Applies the migrations as the owner, and gives the URL of the app role. Undefined when the database
// is anything else: the server then uses the URL that it has, and the readiness check judges the role.
export const smokeDatabase = async (
  url: string,
  files: ReadonlyArray<MigrationFile>,
  roles = { owner: "lugsail_owner", app: APP_ROLE },
): Promise<string | undefined> => {
  const passwords = {
    owner: randomBytes(24).toString("hex"),
    app: randomBytes(24).toString("hex"),
  };

  const isMade = await withConnection(url, (sql) =>
    Effect.gen(function* () {
      if (!(yield* isEmptyForSuperuser(sql, Object.values(roles)))) {
        return false;
      }

      yield* createRole(sql, roles.owner, passwords.owner);
      yield* createRole(sql, roles.app, passwords.app);
      yield* sql`GRANT CREATE ON SCHEMA public TO ${sql(roles.owner)}`;

      return true;
    }),
  );

  if (!isMade) {
    return undefined;
  }

  await migrate(urlAs(url, roles.owner, passwords.owner), files);

  return urlAs(url, roles.app, passwords.app);
};
