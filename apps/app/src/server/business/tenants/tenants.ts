// Keeps the workspaces that people share. Everything else in the product belongs to one of them.
import { Context, type Effect, Schema } from "effect";

import { type ClientId, TenantId, type TenantScope, UserId } from "../../foundation/ids.ts";
import { MAX_PAGE_SIZE, PageLimit, type PageOf } from "../../foundation/pages.ts";
import { action, noInput, type Refused } from "../action/action.ts";
import { Role } from "../members/members.ts";

const TenantName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxCodePoints(80),
  Schema.isPattern(/\S/u),
  Schema.isPattern(/^\P{Cc}*$/u),
);

const Version = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 }));

// A tenant as one of its members sees it. Once made, it stays: nothing removes a tenant yet, and the
// database refuses to.
export const Tenant = Schema.Struct({
  id: TenantId,
  // Null for a personal workspace that nobody named yet. The client shows a text of its own.
  name: Schema.NullOr(TenantName),
  // Goes up by one with each rename.
  version: Version,
  // The user whose personal workspace this is, also for another member of it. Null for any other tenant.
  // Everyone has at most one, and never leaves it. The database holds both.
  personalOf: Schema.NullOr(UserId),
  // The role of the caller.
  role: Role,
});

export type Tenant = typeof Tenant.Type;

export const actions = {
  listTenants: action({
    name: "list_tenants",
    does: "List the tenants that the caller belongs to, a page at a time, and make a personal one if there is none.",
    allowed: "signed-in",
    input: Schema.Struct({
      after: Schema.optionalKey(TenantId),
      limit: Schema.optionalKey(PageLimit),
    }),
    // `next` is the `after` of the next page, and null on the last one.
    output: Schema.Struct({
      tenants: Schema.Array(Tenant).check(Schema.isMaxLength(MAX_PAGE_SIZE)),
      next: Schema.NullOr(TenantId),
    }),
    refuses: [],
  }),
  createTenant: action({
    name: "create_tenant",
    does: "Make a tenant, with the caller as its owner.",
    allowed: "signed-in",
    once: true,
    input: Schema.Struct({ name: TenantName }),
    output: Tenant,
    refuses: ["idempotency-key-reused"],
    records: "tenant.created",
  }),
  readTenant: action({
    name: "read_tenant",
    does: "Read the name and the version of the tenant.",
    allowed: ["owner", "admin", "member"],
    input: noInput,
    output: Tenant,
    refuses: ["not-found"],
  }),
  renameTenant: action({
    name: "rename_tenant",
    does: "Give the tenant another name, unless someone changed it after the caller read it.",
    allowed: ["owner", "admin"],
    // The version that the caller read.
    input: Schema.Struct({ name: TenantName, version: Version }),
    output: Tenant,
    refuses: ["not-found", "forbidden", "version-conflict"],
    records: "tenant.renamed",
  }),
};

// Where tenants are kept. Each change is one atomic step with its audit event, which names the software
// that acted: agentClientId, or null for a person in a browser.
export interface TenantStoreContract {
  // In the order of the tenant IDs.
  readonly list: (userId: UserId, page: PageOf<TenantId>) => Effect.Effect<ReadonlyArray<Tenant>>;
  // Makes one tenant for each key, also when the gate forgot the key.
  readonly create: (
    userId: UserId,
    name: string,
    key: string,
    agentClientId: ClientId | null,
  ) => Effect.Effect<Tenant, Refused<"idempotency-key-reused">>;
  // Makes the personal workspace, or does nothing if the user has one. For every sign-in, and for someone
  // who has no tenant when they ask for the list, because their software may come before they do.
  readonly openPersonal: (userId: UserId, agentClientId: ClientId | null) => Effect.Effect<void>;
  readonly read: (by: TenantScope) => Effect.Effect<Tenant, Refused<"not-found">>;
  // Checks the role again in the same step. It refuses with not-found when the one who acts is no longer
  // in the tenant, and with forbidden when their role is no longer enough.
  readonly rename: (
    by: TenantScope,
    name: string,
    version: number,
  ) => Effect.Effect<Tenant, Refused<"not-found" | "forbidden" | "version-conflict">>;
}

export class TenantStore extends Context.Service<TenantStore, TenantStoreContract>()(
  "TenantStore",
) {}
