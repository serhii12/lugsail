import { Effect, Layer } from "effect";

import type { ClientId, TenantId, TenantScope, UserId } from "../../../../foundation/ids.ts";
import { Refused } from "../../../action/action.ts";
import { MemberStore, type Role } from "../../members.ts";
import {
  LEAVE,
  type Removal,
  REMOVE_MEMBER,
  REMOVE_OWNER,
  ruleToAdd,
  whyNotAdded,
} from "../policy.ts";

// The tenant store holds the same rows.
interface Rows {
  readonly tenants: ReadonlyMap<TenantId, { readonly personalOf: UserId | null }>;
  readonly members: Map<TenantId, Map<UserId, Role>>;
  readonly events: Array<{
    readonly tenantId: TenantId;
    readonly userId: UserId;
    readonly name: string;
    readonly details: string;
    readonly key: string | null;
    readonly agentClientId: ClientId | null;
  }>;
}

const roleIn = ({ members }: Rows, userId: UserId, tenantId: TenantId) =>
  members.get(tenantId)?.get(userId) ?? null;

const takeOut =
  (rows: Rows) =>
  <Code extends string>(
    by: TenantScope,
    userId: UserId,
    { rule, whyNot }: Removal<Code>,
  ): Effect.Effect<void, Refused<Code>> =>
    Effect.suspend(() => {
      const { tenantId } = by;
      const present = rows.members.get(tenantId) ?? new Map<UserId, Role>();
      const role = roleIn(rows, userId, tenantId);

      const code = whyNot({
        actor: roleIn(rows, by.userId, tenantId),
        role,
        isPersonal: rows.tenants.get(tenantId)?.personalOf === userId,
        hasOtherOwner: [...present].some(([id, held]) => held === "owner" && id !== userId),
      });

      if (code !== null) {
        return Effect.fail(new Refused(code));
      }

      present.delete(userId);
      rows.events.push({
        tenantId,
        userId: by.userId,
        name: rule.records,
        details: JSON.stringify({ userId, role }),
        key: null,
        agentClientId: by.agentClientId,
      });

      return Effect.void;
    });

export const memoryMemberStore = (rows: Rows): Layer.Layer<MemberStore> => {
  const { members, events } = rows;
  const remove = takeOut(rows);

  return Layer.succeed(MemberStore)({
    roleOf: (userId, tenantId) => Effect.sync(() => roleIn(rows, userId, tenantId)),

    list: ({ tenantId }, { after, limit }) =>
      Effect.sync(() =>
        [...(members.get(tenantId) ?? [])]
          .flatMap(([userId, role]) => (userId > (after ?? "") ? [{ userId, role }] : []))
          .toSorted((a, b) => (a.userId < b.userId ? -1 : 1))
          .slice(0, limit),
      ),

    add: ({ tenantId, userId, agentClientId }, member, key) =>
      Effect.suspend(() => {
        const rule = ruleToAdd(member.role);
        const details = JSON.stringify(member);

        const earlier = events.find((found) => found.userId === userId && found.key === key);

        const actor = roleIn(rows, userId, tenantId);

        if (
          earlier !== undefined ||
          actor === null ||
          !rule.allowed.includes(actor) ||
          roleIn(rows, member.userId, tenantId) !== null
        ) {
          const code = whyNotAdded(rule, {
            // Whichever software asks again: a key belongs to the user.
            isSame:
              earlier?.tenantId === tenantId &&
              earlier.name === rule.records &&
              earlier.details === details,
            isKeyUsed: earlier !== undefined,
            actor,
          });

          return code === null ? Effect.void : Effect.fail(new Refused(code));
        }

        members.get(tenantId)?.set(member.userId, member.role);
        events.push({ tenantId, userId, name: rule.records, details, key, agentClientId });

        return Effect.void;
      }),

    remove: (by, userId) => remove(by, userId, REMOVE_MEMBER),
    removeOwner: (by, userId) => remove(by, userId, REMOVE_OWNER),
    leave: (by) => remove(by, by.userId, LEAVE),
  });
};
