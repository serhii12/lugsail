import { Effect } from "effect";

import type { TenantScope, UserId } from "../../../foundation/ids.ts";
import { cutPage, pageFrom } from "../../../foundation/pages.ts";
import { implement, type Membership } from "../../action/action.ts";
import { actions, type Member, MemberStore } from "../members.ts";

interface Admitted {
  readonly caller: { readonly user: { readonly userId: UserId }; readonly membership: Membership };
}

const scopeOf = ({ caller }: Admitted): TenantScope => ({
  tenantId: caller.membership.tenantId,
  userId: caller.user.userId,
});

const add = (call: Admitted & { readonly idempotencyKey: string | null }, member: Member) =>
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
