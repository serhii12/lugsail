import { Effect } from "effect";

import type { Services } from "../../src/server/app/services.ts";
import { MemberStore } from "../../src/server/business/members/members.ts";
import { members } from "../../src/server/business/members/ready.ts";
import { tenants } from "../../src/server/business/tenants/ready.ts";
import { TenantStore } from "../../src/server/business/tenants/tenants.ts";
import { publicCall, userCalled } from "../support/calls.ts";
import type { OnceCase } from "./once.ts";

const PAGE = { after: null, limit: 10 };

const someone = Effect.sync(() => userCalled(crypto.randomUUID()));

const signedIn = Effect.map(someone, (user) => ({
  ...publicCall(),
  caller: { door: "http" as const, user, membership: null },
}));

const owner = Effect.gen(function* () {
  const user = yield* someone;
  const store = yield* TenantStore;
  const { id } = yield* Effect.orDie(store.create(user.userId, "Acme", crypto.randomUUID()));

  return {
    ...publicCall(),
    caller: {
      door: "http" as const,
      user,
      membership: { tenantId: id, role: "owner" as const },
    },
  };
});

const countTenants: OnceCase<Services>["effects"] = ({ caller: { user } }) =>
  user === null
    ? Effect.die("Nobody is signed in")
    : TenantStore.use((store) => store.list(user.userId, PAGE)).pipe(
        Effect.map((found) => found.length),
      );

const countMembers: OnceCase<Services>["effects"] = ({ caller: { user, membership } }) =>
  user === null || membership === null
    ? Effect.die("Nobody is in a tenant")
    : MemberStore.use((store) =>
        store.list({ tenantId: membership.tenantId, userId: user.userId }, PAGE),
      ).pipe(Effect.map((found) => found.length));

// Every `once` action of the product. Each database runs all of them through the contract.
export const onceActions: ReadonlyArray<OnceCase<Services>> = [
  {
    ready: tenants.createTenant,
    call: signedIn,
    input: { name: "One" },
    other: { name: "Two" },
    effects: countTenants,
  },
  {
    ready: members.addMember,
    call: owner,
    input: { userId: "bob", role: "member" },
    other: { userId: "cleo", role: "admin" },
    effects: countMembers,
  },
  {
    ready: members.addOwner,
    call: owner,
    input: { userId: "bob" },
    other: { userId: "cleo" },
    effects: countMembers,
  },
];
