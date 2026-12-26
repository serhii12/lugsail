import { actions, type Role } from "../members.ts";

// What a store needs of an action, so that it keeps no list of its own.
interface Rule {
  readonly allowed: ReadonlyArray<Role>;
  readonly records: string;
}

const ruleOf = ({ allowed, records }: Rule): Rule => ({ allowed, records });

const REMOVES_MEMBER = ruleOf(actions.removeMember);
const REMOVES_OWNER = ruleOf(actions.removeOwner);
const LEAVES = ruleOf(actions.leaveTenant);

interface Standing {
  // The role of the one who acts, and of the one who goes. Null when they are not in the tenant.
  readonly actor: Role | null;
  readonly role: Role | null;
  readonly isPersonal: boolean;
  readonly hasOtherOwner: boolean;
}

export interface Removal<Code extends string> {
  readonly rule: Rule;
  // Who can go this way.
  readonly takes: ReadonlyArray<Role>;
  // Why this person stays, or null when they may go. A store may say the same in SQL.
  readonly whyNot: (standing: Standing) => Code | null;
}

// Null when the one who acts still may.
const whyNotActor = ({ allowed }: Rule, actor: Role | null) => {
  if (actor === null) {
    return "not-found";
  }

  return allowed.includes(actor) ? null : "forbidden";
};

const whyMemberStays = ({ role }: Standing) => {
  if (role === null) {
    return "not-found";
  }

  return role === "owner" ? "is-owner" : null;
};

const whyOwnerStays = ({ role, isPersonal, hasOtherOwner }: Standing) => {
  if (role !== "owner") {
    return "not-found";
  }

  if (isPersonal) {
    return "personal-workspace";
  }

  return hasOtherOwner ? null : "last-owner";
};

export const REMOVE_MEMBER: Removal<"not-found" | "forbidden" | "is-owner"> = {
  rule: REMOVES_MEMBER,
  takes: ["admin", "member"],
  whyNot: (standing) => whyNotActor(REMOVES_MEMBER, standing.actor) ?? whyMemberStays(standing),
};

export const REMOVE_OWNER: Removal<
  "not-found" | "forbidden" | "last-owner" | "personal-workspace"
> = {
  rule: REMOVES_OWNER,
  takes: ["owner"],
  whyNot: (standing) => whyNotActor(REMOVES_OWNER, standing.actor) ?? whyOwnerStays(standing),
};

// The one who acts is the one who goes, so one role says both.
export const LEAVE: Removal<"not-found" | "forbidden"> = {
  rule: LEAVES,
  takes: LEAVES.allowed,
  whyNot: ({ actor }) => whyNotActor(LEAVES, actor),
};

export const ruleToAdd = (role: Role): Rule =>
  ruleOf(role === "owner" ? actions.addOwner : actions.addMember);

export interface Attempt {
  // The same request added this person before.
  readonly isSame: boolean;
  readonly isKeyUsed: boolean;
  readonly actor: Role | null;
}

// Why nothing was added, or null when an earlier run of the same request did it.
export const whyNotAdded = (rule: Rule, { isSame, isKeyUsed, actor }: Attempt) => {
  if (isSame) {
    return null;
  }

  return isKeyUsed ? "idempotency-key-reused" : (whyNotActor(rule, actor) ?? "already-member");
};
