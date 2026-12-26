import { Effect } from "effect";

import { cutPage, pageFrom } from "../../../foundation/pages.ts";
import { implement } from "../../action/action.ts";
import { actions, TenantStore } from "../tenants.ts";

export const tenants = implement(actions, {
  listTenants: ({ caller }, asked) => {
    const page = pageFrom(asked);

    return TenantStore.use((store) => store.list(caller.user.userId, page)).pipe(
      Effect.map((found) => cutPage(found, page, ({ id }) => id)),
      Effect.map(({ items, next }) => ({ tenants: items, next })),
    );
  },
  createTenant: ({ caller, idempotencyKey }, { name }) =>
    TenantStore.use((store) => store.create(caller.user.userId, name, idempotencyKey)),
  readTenant: ({ caller }) =>
    TenantStore.use((store) =>
      store.read({ tenantId: caller.membership.tenantId, userId: caller.user.userId }),
    ),
  renameTenant: ({ caller }, { name, version }) =>
    TenantStore.use((store) =>
      store.rename(
        { tenantId: caller.membership.tenantId, userId: caller.user.userId },
        name,
        version,
      ),
    ),
});
