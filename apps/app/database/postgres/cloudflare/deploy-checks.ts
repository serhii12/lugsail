import { type Effect, Option } from "effect";

import { findRoleRisks } from "../../../src/server/foundation/postgres-role.ts";
import { withConnection } from "../connect.ts";

type RoleRisks = Option.Option.Value<Effect.Success<ReturnType<typeof findRoleRisks>>>;

const FIXES: Readonly<Record<keyof RoleRisks, string>> = {
  bypasses:
    "can skip row-level security, so it could read every tenant. Remove SUPERUSER and BYPASSRLS from it and from the roles it is a member of.",
  managesRoles:
    "can manage roles, so it could make itself the owner. Remove CREATEROLE from it and from the roles it is a member of.",
  owns: "owns something in this database, so it could turn row-level security off. Let the owner role own the database and everything in it.",
  creates:
    "can create objects in this database. Run REVOKE CREATE on the database and on each schema, for this role, for PUBLIC and for the roles it is a member of.",
  hasServerRole:
    "is a member of a pg_ role that Postgres ships, and some of those lead to superuser. Revoke that membership, also from the roles it is a member of.",
  hasExtraRights:
    "has more rights on a table than SELECT, INSERT, UPDATE and DELETE. Revoke the others, also from PUBLIC and from the roles it is a member of.",
  switches:
    "switches to another role when it connects, and could switch back. Run ALTER ROLE ... RESET role on it.",
};

const RISKS = [
  "bypasses",
  "managesRoles",
  "owns",
  "creates",
  "hasServerRole",
  "hasExtraRights",
  "switches",
] as const;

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
    const reason = error instanceof Error ? error.message : "unknown error";

    return [`The check could not use DATABASE_OWNER_URL: ${reason}`];
  }
};
