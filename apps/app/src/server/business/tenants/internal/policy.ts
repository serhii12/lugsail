import type { Role } from "../../members/members.ts";
import { actions, type Tenant } from "../tenants.ts";

export const RENAMERS: ReadonlyArray<Role> = actions.renameTenant.allowed;

// Why a rename changes nothing, or null when it may go on. `found` is what the one who acts sees.
export const whyNotRenamed = (found: Tenant | undefined, version: number) => {
  if (found === undefined) {
    return "not-found";
  }

  if (!RENAMERS.includes(found.role)) {
    return "forbidden";
  }

  return found.version === version ? null : "version-conflict";
};
