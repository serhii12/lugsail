import { Effect } from "effect";

import type { TenantScope } from "../../../foundation/ids.ts";
import { cutPage, pageFrom } from "../../../foundation/pages.ts";
import { implement, type Membership, type User } from "../../action/action.ts";
import { actions, type Member, MemberStore } from "../members.ts";

interface Admitted {
  readonly caller: { readonly user: User; readonly membership: Membership };
}

const scopeOf = ({ caller: { user, membership } }: Admitted): TenantScope => ({
  tenantId: membership.tenantId,
  userId: user.userId,
  agentClientId: user.agent?.clientId ?? null,
});

const add = (call: Admitted & { readonly idempotencyKey: string }, member: Member) =>
  MemberStore.use((store) => store.add(scopeOf(call), member, call.idempotencyKey)).pipe(
    Effect.as(member),
  );

export const members = implement(actions, {
  listMembers: (call, asked) => {
    const page = pageFrom(asked);

    return MemberStore.use((store) => store.list(scopeOf(call), page)).pipe(
      Effect.map((found) => cutPage(found, page, ({ userId }) => userId)),
      Effect.map(({ items, next }) => ({ members: items, next })),
    );
  },
  addMember: (call, member) => add(call, member),
  addOwner: (call, { userId }) => add(call, { userId, role: "owner" }),
  removeMember: (call, { userId }) =>
    MemberStore.use((store) => store.remove(scopeOf(call), userId)).pipe(Effect.as(null)),
  removeOwner: (call, { userId }) =>
    MemberStore.use((store) => store.removeOwner(scopeOf(call), userId)).pipe(Effect.as(null)),
  leaveTenant: (call) =>
    MemberStore.use((store) => store.leave(scopeOf(call))).pipe(Effect.as(null)),
});
