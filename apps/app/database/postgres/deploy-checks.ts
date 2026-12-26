import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Effect, Schema } from "effect";

import { withConnection } from "./connect.ts";

const CF = join(import.meta.dirname, "../../node_modules/.bin/cf");

const decodeRole = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ bypasses: Schema.Boolean, owns: Schema.Boolean })),
);

// The same rule as postgresProbe in src/server/foundation/postgres.ts, for a role that this
// connection does not use.
const readRole = (ownerUrl: string, role: string) =>
  withConnection(ownerUrl, (sql) =>
    Effect.flatMap(
      sql`SELECT
            EXISTS (
              SELECT 1 FROM pg_roles r
              WHERE (r.rolsuper OR r.rolbypassrls) AND pg_has_role(app.oid, r.oid, 'MEMBER')
            ) AS bypasses,
            EXISTS (
              SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.relkind IN ('r', 'p')
                AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                AND pg_has_role(app.oid, c.relowner, 'MEMBER')
            ) AS owns
          FROM pg_roles app WHERE app.rolname = ${role}`,
      (rows) => Effect.orDie(decodeRole(rows)),
    ),
  );

export const roleProblems = async (
  ownerUrl: string,
  role: string,
): Promise<ReadonlyArray<string>> => {
  try {
    const [found] = await readRole(ownerUrl, role);

    if (found === undefined) {
      return [`The database has no role ${role}. Create it before the first migration.`];
    }

    return [
      ...(found.bypasses
        ? [
            `The database role ${role} can skip row-level security, so it could read every tenant. Remove SUPERUSER and BYPASSRLS from it and from the roles it is a member of.`,
          ]
        : []),
      ...(found.owns
        ? [
            `The database role ${role} owns a table, so it could turn row-level security off. Let the owner role own every table.`,
          ]
        : []),
    ];
  } catch (error) {
    // The message only. The error itself can hold the address, and the password is in it.
    const reason = error instanceof Error ? error.message : "unknown error";

    return [`The check could not use DATABASE_OWNER_URL: ${reason}`];
  }
};

const decodeHyperdrive = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      origin: Schema.Struct({ user: Schema.String }),
      caching: Schema.optionalKey(Schema.Struct({ disabled: Schema.optionalKey(Schema.Boolean) })),
    }),
  ),
);

export const hyperdriveProblems = async (
  id: string,
  role: string,
  env: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<string>> => {
  if (/^0*$/u.test(id)) {
    return [
      "The production Hyperdrive ID is empty. Create the config, then put its ID in database/postgres/binding.ts.",
    ];
  }

  try {
    const { stdout } = await promisify(execFile)(CF, ["hyperdrive", "get", id], {
      env: { ...process.env, ...env },
      timeout: 30_000,
    });

    const { origin, caching } = decodeHyperdrive(stdout);

    return [
      ...(caching?.disabled === true
        ? []
        : [
            `Query caching is on for Hyperdrive ${id}, so a read can be a minute old. Run: cf hyperdrive edit ${id} --caching-disabled`,
          ]),
      // Some hosts add the branch or project to the user name, after a dot.
      ...(origin.user.split(".")[0] === role
        ? []
        : [`Hyperdrive ${id} connects as ${origin.user}. It must connect as ${role}.`]),
    ];
  } catch {
    return [
      `cf could not read Hyperdrive ${id}. Check the ID, and give the API token Hyperdrive Read.`,
    ];
  }
};
