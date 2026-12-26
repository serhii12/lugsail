import type { Role } from "../members.ts";

export interface Standing {
  // The role of the one who acts, and of the one who goes. Null when they are not in the tenant.
  readonly actor: Role | null;
  readonly role: Role | null;
  readonly isPersonal: boolean;
  readonly hasOtherOwner: boolean;
}

export interface Removal<Code extends string> {
  readonly event: "member.removed" | "member.left";
  readonly roles: ReadonlyArray<Role>;
  // Why this person stays, or null when they may go. A store may say the same in SQL.
  readonly whyNot: (standing: Standing) => Code | null;
}

const whyOwnerStays = ({ isPersonal, hasOtherOwner }: Standing) => {
  if (isPersonal) {
    return "personal-workspace";
  }

  return hasOtherOwner ? null : "last-owner";
};

const isMissing = ({ actor, role }: Standing): boolean => actor === null || role === null;

export const REMOVE_MEMBER: Removal<"not-found" | "is-owner"> = {
  event: "member.removed",
  roles: ["admin", "member"],
  whyNot: (standing) => {
    if (isMissing(standing)) {
      return "not-found";
    }

    return standing.role === "owner" ? "is-owner" : null;
  },
};

type OwnerStays = "not-found" | "last-owner" | "personal-workspace";

export const REMOVE_OWNER: Removal<OwnerStays> = {
  event: "member.removed",
  roles: ["owner"],
  whyNot: (standing) =>
    isMissing(standing) || standing.role !== "owner" ? "not-found" : whyOwnerStays(standing),
};

export const LEAVE: Removal<OwnerStays> = {
  event: "member.left",
  roles: ["owner", "admin", "member"],
  whyNot: (standing) => {
    if (isMissing(standing)) {
      return "not-found";
    }

    return standing.role === "owner" ? whyOwnerStays(standing) : null;
  },
};

export interface Attempt {
  // The same request added this person before.
  readonly isSame: boolean;
  readonly isKeyUsed: boolean;
  readonly isActorHere: boolean;
}

// Why nothing was added, or null when an earlier run of the same request did it.
export const whyNotAdded = ({ isSame, isKeyUsed, isActorHere }: Attempt) => {
  if (isSame) {
    return null;
  }

  if (isKeyUsed) {
    return "idempotency-key-reused";
  }

  return isActorHere ? "already-member" : "not-found";
};
