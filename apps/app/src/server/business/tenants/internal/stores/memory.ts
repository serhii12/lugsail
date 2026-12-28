import { Effect, Layer } from "effect";

import {
  type ClientId,
  TenantId,
  type TenantScope,
  type UserId,
} from "../../../../foundation/ids.ts";
import { Refused } from "../../../action/action.ts";
import type { Role } from "../../../members/members.ts";
import { actions, type Tenant, TenantStore } from "../../tenants.ts";
import { whyNotRenamed } from "../policy.ts";

interface Row {
  readonly name: string | null;
  readonly version: number;
  readonly personalOf: UserId | null;
}

// The member store holds the same rows.
export interface Rows {
  readonly tenants: Map<TenantId, Row>;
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

const seenBy = ({ tenants, members }: Rows, userId: UserId, id: TenantId): Tenant | null => {
  const row = tenants.get(id);
  const role = members.get(id)?.get(userId);

  return row === undefined || role === undefined
    ? null
    : { id, name: row.name, version: row.version, personal: row.personalOf === userId, role };
};

interface New {
  readonly userId: UserId;
  readonly name: string | null;
  readonly key: string | null;
  readonly agentClientId: ClientId | null;
}

const make = (
  { tenants, members, events }: Rows,
  { userId, name, key, agentClientId }: New,
): Tenant => {
  const id = TenantId.make(crypto.randomUUID());
  const personal = name === null;

  tenants.set(id, { name, version: 1, personalOf: personal ? userId : null });
  members.set(id, new Map([[userId, "owner"]]));
  events.push({
    tenantId: id,
    userId,
    name: actions.createTenant.records,
    details: JSON.stringify({ name }),
    key,
    agentClientId,
  });

  return { id, name, version: 1, personal, role: "owner" };
};

const rename = (
  { tenants, events }: Rows,
  { tenantId, userId, agentClientId }: TenantScope,
  name: string,
) => {
  const row = tenants.get(tenantId);

  if (row !== undefined) {
    tenants.set(tenantId, { ...row, name, version: row.version + 1 });
    events.push({
      tenantId,
      userId,
      name: actions.renameTenant.records,
      details: JSON.stringify({ name }),
      key: null,
      agentClientId,
    });
  }
};

export const memoryTenantStore = (rows: Rows): Layer.Layer<TenantStore> => {
  const { tenants, events } = rows;

  return Layer.succeed(TenantStore)({
    list: (userId, { after, limit }) =>
      Effect.sync(() =>
        [...tenants.keys()]
          .toSorted()
          .flatMap((id) => seenBy(rows, userId, id) ?? [])
          .filter(({ id }) => id > (after ?? ""))
          .slice(0, limit),
      ),

    create: (userId, name, key, agentClientId) =>
      Effect.suspend(() => {
        const earlier = events.find((event) => event.userId === userId && event.key === key);

        if (earlier === undefined) {
          return Effect.succeed(make(rows, { userId, name, key, agentClientId }));
        }

        const isSame =
          earlier.name === actions.createTenant.records &&
          earlier.details === JSON.stringify({ name });

        const tenant = isSame ? seenBy(rows, userId, earlier.tenantId) : null;

        return tenant === null
          ? Effect.fail(new Refused("idempotency-key-reused"))
          : Effect.succeed(tenant);
      }),

    openPersonal: (userId, agentClientId) =>
      Effect.sync(() => {
        if (![...tenants.values()].some(({ personalOf }) => personalOf === userId)) {
          make(rows, { userId, name: null, key: null, agentClientId });
        }
      }),

    read: ({ tenantId, userId }) =>
      Effect.suspend(() => {
        const tenant = seenBy(rows, userId, tenantId);

        return tenant === null ? Effect.fail(new Refused("not-found")) : Effect.succeed(tenant);
      }),

    rename: Effect.fnUntraced(function* (by, name, version) {
      const tenant = seenBy(rows, by.userId, by.tenantId) ?? undefined;
      const code = whyNotRenamed(tenant, version);

      if (tenant === undefined || code !== null) {
        return yield* Effect.fail(new Refused(code ?? "not-found"));
      }

      rename(rows, by, name);

      return { ...tenant, name, version: version + 1 };
    }),
  });
};
