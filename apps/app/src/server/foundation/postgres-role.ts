// Says what a database role could do beyond what the app may.
import { Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { oneStep } from "./postgres.ts";

const RoleRisks = Schema.Struct({
  // Skips row-level security.
  bypasses: Schema.Boolean,
  // Can give roles, itself included, to anyone.
  managesRoles: Schema.Boolean,
  // Owns something in this database, or the database. An owner can turn the policies off.
  owns: Schema.Boolean,
  // Can make new objects, which it would then own.
  creates: Schema.Boolean,
  // Is a member of a role that Postgres ships, such as pg_execute_server_program.
  hasServerRole: Schema.Boolean,
  // Has more than SELECT, INSERT, UPDATE and DELETE on a table.
  hasExtraRights: Schema.Boolean,
  // Signs in as one role and acts as another. RESET ROLE would undo that.
  switches: Schema.Boolean,
});

const decodeRisks = Schema.decodeUnknownEffect(Schema.Array(RoleRisks));

// What makes a role unsafe for the app, counting every role that it can become. Null means the
// role that this connection signed in as. Finds nothing when the role does not exist.
export const findRoleRisks = (
  sql: SqlClient,
  role: string | null,
): Effect.Effect<Option.Option<typeof RoleRisks.Type>, SqlError> =>
  oneStep(sql, [
    sql`SELECT
          bool_or(r.rolsuper OR r.rolbypassrls) AS bypasses,
          bool_or(r.rolcreaterole) AS "managesRoles",
          bool_or(EXISTS (
            SELECT 1 FROM pg_shdepend d
            WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o'
              AND (d.dbid = db.oid
                OR (d.classid = 'pg_database'::regclass AND d.objid = db.oid))
          )) AS owns,
          bool_or(has_database_privilege(r.oid, db.oid, 'CREATE') OR EXISTS (
            SELECT 1 FROM pg_namespace n
            WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
              AND has_schema_privilege(r.oid, n.oid, 'CREATE')
          )) AS creates,
          bool_or(r.rolname ~ '^pg_') AS "hasServerRole",
          bool_or(EXISTS (
            SELECT 1 FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN LATERAL (
              SELECT c.relacl AS acl
              UNION ALL SELECT a.attacl FROM pg_attribute a WHERE a.attrelid = c.oid
            ) granted
            CROSS JOIN LATERAL aclexplode(granted.acl) one
            WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
              AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
              AND one.grantee IN (0, r.oid)
              AND one.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
              -- Not the tables of an extension: pg_net gives everyone all rights on its own.
              AND NOT EXISTS (
                SELECT 1 FROM pg_depend e
                WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')
          )) AS "hasExtraRights",
          bool_or((${role}::text IS NULL AND session_user <> current_user) OR EXISTS (
            SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) setting
            WHERE s.setrole IN (0, app.oid) AND s.setdatabase IN (0, db.oid)
              AND setting LIKE 'role=%'
          )) AS switches
        FROM pg_roles app
        JOIN pg_roles r ON pg_has_role(app.oid, r.oid, 'MEMBER')
        JOIN pg_database db ON db.datname = current_database()
        WHERE app.rolname = coalesce(${role}, session_user)
        GROUP BY app.oid`,
  ]).pipe(
    Effect.flatMap(([rows]) => Effect.orDie(decodeRisks(rows))),
    Effect.map(([risks]) => Option.fromNullishOr(risks)),
  );
