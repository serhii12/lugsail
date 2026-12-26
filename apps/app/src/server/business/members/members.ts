// Says who belongs to a tenant, and as what: owner, admin or member.
import { Context, type Effect, Schema } from "effect";

import { type TenantId, type TenantScope, UserId } from "../../foundation/ids.ts";
import { PageLimit, type PageOf } from "../../foundation/pages.ts";
import { action, noInput, type Refused } from "../action/action.ts";

// Someone is in a tenant with one role, or not in it. Only two moves exist: add and remove. A role
// never changes in between, so to give another one, remove the person and add them again.
// The database refuses any other role, a change of role, and a tenant with no owner.
export const Role = Schema.Literals(["owner", "admin", "member"]);

export type Role = typeof Role.Type;

export const Member = Schema.Struct({ userId: UserId, role: Role });

export type Member = typeof Member.Type;

export const actions = {
  listMembers: action({
    name: "list_members",
    does: "List who belongs to the tenant, a page at a time.",
    allowed: ["owner", "admin", "member"],
    input: Schema.Struct({
      after: Schema.optionalKey(UserId),
      limit: Schema.optionalKey(PageLimit),
    }),
    // `next` is the `after` of the next page, and null on the last one.
    output: Schema.Struct({ members: Schema.Array(Member), next: Schema.NullOr(UserId) }),
    refuses: [],
  }),
  // The app has no list of users, so it cannot tell that a user ID is wrong.
  addMember: action({
    name: "add_member",
    does: "Add someone to the tenant as an admin or a member.",
    allowed: ["owner", "admin"],
    once: true,
    input: Schema.Struct({ userId: UserId, role: Schema.Literals(["admin", "member"]) }),
    output: Member,
    refuses: ["not-found", "already-member", "idempotency-key-reused"],
    records: "member.added",
  }),
  addOwner: action({
    name: "add_owner",
    does: "Add someone to the tenant as an owner, which only an owner may do.",
    allowed: ["owner"],
    confirm: true,
    once: true,
    input: Schema.Struct({ userId: UserId }),
    output: Member,
    refuses: ["not-found", "already-member", "idempotency-key-reused"],
    records: "member.added",
  }),
  removeMember: action({
    name: "remove_member",
    does: "Remove an admin or a member from the tenant, but never an owner.",
    allowed: ["owner", "admin"],
    input: Schema.Struct({ userId: UserId }),
    output: Schema.Null,
    refuses: ["not-found", "is-owner"],
    records: "member.removed",
  }),
  removeOwner: action({
    name: "remove_owner",
    does: "Remove an owner from the tenant, which only an owner may do, and never the last one.",
    allowed: ["owner"],
    confirm: true,
    input: Schema.Struct({ userId: UserId }),
    output: Schema.Null,
    refuses: ["not-found", "last-owner", "personal-workspace"],
    records: "member.removed",
  }),
  leaveTenant: action({
    name: "leave_tenant",
    does: "Leave the tenant, unless the caller is its last owner or it is their personal workspace.",
    allowed: ["owner", "admin", "member"],
    input: noInput,
    output: Schema.Null,
    refuses: ["not-found", "last-owner", "personal-workspace"],
    records: "member.left",
  }),
};

// Where members are kept. Each change is one atomic step with its audit event. It is refused with
// not-found when the one who acts was removed a moment ago.
export interface MemberStoreContract {
  readonly roleOf: (userId: UserId, tenantId: TenantId) => Effect.Effect<Role | null>;
  // In the order of the user IDs.
  readonly list: (by: TenantScope, page: PageOf<UserId>) => Effect.Effect<ReadonlyArray<Member>>;
  // Adds once for each key, also when the gate forgot the key.
  readonly add: (
    by: TenantScope,
    member: Member,
    key: string | null,
  ) => Effect.Effect<void, Refused<"not-found" | "already-member" | "idempotency-key-reused">>;
  readonly remove: (
    by: TenantScope,
    userId: UserId,
  ) => Effect.Effect<void, Refused<"not-found" | "is-owner">>;
  readonly removeOwner: (
    by: TenantScope,
    userId: UserId,
  ) => Effect.Effect<void, Refused<"not-found" | "last-owner" | "personal-workspace">>;
  readonly leave: (
    by: TenantScope,
  ) => Effect.Effect<void, Refused<"not-found" | "last-owner" | "personal-workspace">>;
}

export class MemberStore extends Context.Service<MemberStore, MemberStoreContract>()(
  "MemberStore",
) {}
