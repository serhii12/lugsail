import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Option, Schema } from "effect";

import { findRoleRisks, type RoleRisks } from "../../src/server/foundation/postgres.ts";
import { withConnection } from "./connect.ts";

const CF = join(import.meta.dirname, "../../node_modules/.bin/cf");

const FIXES: Readonly<Record<keyof RoleRisks, string>> = {
  bypasses:
    "can skip row-level security, so it could read every tenant. Remove SUPERUSER and BYPASSRLS from it and from the roles it is a member of.",
  managesRoles:
    "can manage roles, so it could make itself the owner. Remove CREATEROLE from it and from the roles it is a member of.",
  owns: "owns something in this database, so it could turn row-level security off. Let the owner role own the database and everything in it.",
  creates:
    "can create objects in this database. Run REVOKE CREATE on the database and on each schema, for this role, for PUBLIC and for the roles it is a member of.",
};

const RISKS = ["bypasses", "managesRoles", "owns", "creates"] as const;

export const roleProblems = async (
  ownerUrl: string,
  role: string,
): Promise<ReadonlyArray<string>> => {
  try {
    const risks = await withConnection(ownerUrl, (sql) => findRoleRisks(sql, role));

    return Option.match(risks, {
      onNone: () => [`The database has no role ${role}. Create it before the first migration.`],
      onSome: (found) =>
        RISKS.flatMap((risk) => (found[risk] ? [`The database role ${role} ${FIXES[risk]}`] : [])),
    });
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
