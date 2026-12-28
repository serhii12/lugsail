import { Effect } from "effect";

import type { AppServices } from "../../src/server/app/services.ts";
import type { Call, Membership, User } from "../../src/server/business/action/action.ts";
import { MemberStore, type Role } from "../../src/server/business/members/members.ts";
import { members } from "../../src/server/business/members/ready.ts";
import { tenants } from "../../src/server/business/tenants/ready.ts";
import { TenantStore } from "../../src/server/business/tenants/tenants.ts";
import { publicCall, userCalled } from "../support/calls.ts";
import { userNamed } from "../support/people.ts";
import type { Asked, OnceCase } from "./once.ts";

const PAGE = { after: null, limit: 10 };

const callBy = (user: User, membership: Membership | null): Call => ({
  ...publicCall(),
  caller: { door: "http", user, membership },
});

const join = ({ tenantId }: Membership, by: User, { userId }: User, role: Role) =>
  MemberStore.use((store) =>
    store.add(
      { tenantId, userId: by.userId, agentClientId: null },
      { userId, role },
      crypto.randomUUID(),
    ),
  ).pipe(Effect.orDie);

const newTenant = ({ userId }: User) =>
  TenantStore.use((store) => store.create(userId, "Acme", crypto.randomUUID(), null)).pipe(
    Effect.map(({ id }): Membership => ({ tenantId: id, role: "owner" })),
    Effect.orDie,
  );

const owner: OnceCase<AppServices>["call"] = (user, beside) => {
  const { user: by = null, membership = null } = beside?.caller ?? {};

  return by === null || membership === null
    ? Effect.map(newTenant(user), (made) => callBy(user, made))
    : Effect.as(join(membership, by, user, "owner"), callBy(user, membership));
};

// Someone who was an owner when the gate looked, and has this role by now.
const formerOwner = (role: Role | null, input: Asked["input"]) =>
  Effect.gen(function* () {
    const [by, user] = [userCalled(crypto.randomUUID()), userCalled(crypto.randomUUID())];
    const membership = yield* newTenant(by);

    if (role !== null) {
      yield* join(membership, by, user, role);
    }

    return { call: callBy(user, membership), input };
  });

const refusedToAdd = (input: Asked["input"]): OnceCase<AppServices>["refused"] => ({
  "not-found": formerOwner(null, input),
  forbidden: formerOwner("member", input),
  "already-member": Effect.suspend(() => {
    const user = userCalled(crypto.randomUUID());

    return Effect.map(owner(user, null), (call) => ({
      call,
      input: { ...input, userId: user.userId },
    }));
  }),
});

const countTenants: OnceCase<AppServices>["effects"] = ({ caller: { user } }) =>
  user === null
    ? Effect.die("Nobody is signed in")
    : TenantStore.use((store) => store.list(user.userId, PAGE)).pipe(
        Effect.map((found) => found.length),
      );

const countMembers: OnceCase<AppServices>["effects"] = ({ caller: { user, membership } }) =>
  user === null || membership === null
    ? Effect.die("Nobody is in a tenant")
    : MemberStore.use((store) =>
        store.list(
          { tenantId: membership.tenantId, userId: user.userId, agentClientId: null },
          PAGE,
        ),
      ).pipe(Effect.map((found) => found.length));

const MEMBER = { userId: userNamed("bob"), role: "member" };
const OWNER = { userId: userNamed("bob") };

// Every `once` action of the product. Each database runs all of them through the contract.
export const onceActions: ReadonlyArray<OnceCase<AppServices>> = [
  {
    ready: tenants.createTenant,
    call: (user) => Effect.succeed(callBy(user, null)),
    input: { name: "One" },
    other: { name: "Two" },
    effects: countTenants,
    refused: {},
  },
  {
    ready: members.addMember,
    call: owner,
    input: MEMBER,
    other: { userId: userNamed("cleo"), role: "admin" },
    effects: countMembers,
    refused: refusedToAdd(MEMBER),
  },
  {
    ready: members.addOwner,
    call: owner,
    input: OWNER,
    other: { userId: userNamed("cleo") },
    effects: countMembers,
    refused: refusedToAdd(OWNER),
  },
];
