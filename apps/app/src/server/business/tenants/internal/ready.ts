import { Effect } from "effect";

import type { TenantScope } from "../../../foundation/ids.ts";
import { cutPage, pageFrom } from "../../../foundation/pages.ts";
import { implement, type Membership, type User } from "../../action/action.ts";
import { actions, TenantStore } from "../tenants.ts";

interface Admitted {
  readonly caller: { readonly user: User; readonly membership: Membership };
}

const agentOf = ({ agent }: User) => agent?.clientId ?? null;

const scopeOf = ({ caller: { user, membership } }: Admitted): TenantScope => ({
  tenantId: membership.tenantId,
  userId: user.userId,
  agentClientId: agentOf(user),
});

export const tenants = implement(actions, {
  listTenants: ({ caller }, asked) => {
    const page = pageFrom(asked);

    return TenantStore.use((store) => store.list(caller.user.userId, page)).pipe(
      Effect.map((found) => cutPage(found, page, ({ id }) => id)),
      Effect.map(({ items, next }) => ({ tenants: items, next })),
    );
  },
  createTenant: ({ caller, idempotencyKey }, { name }) =>
    TenantStore.use((store) =>
      store.create(caller.user.userId, name, idempotencyKey, agentOf(caller.user)),
    ),
  readTenant: (call) => TenantStore.use((store) => store.read(scopeOf(call))),
  renameTenant: (call, { name, version }) =>
    TenantStore.use((store) => store.rename(scopeOf(call), name, version)),
});
