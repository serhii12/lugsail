import { type Effect, Option, Schema } from "effect";
import type { MiddlewareHandler } from "hono";

import type { Role } from "../../business/action/action.ts";
import { TenantId, type UserId } from "../../foundation/ids.ts";
import type { AppEnv } from "../env.ts";
import { runEffect } from "../run-effect.ts";
import type { Services } from "../services.ts";
import { middleware } from "./known.ts";

// The role of a user in a tenant. Null when the user is no member, or there is no such tenant.
export type FindRole = (
  userId: UserId,
  tenantId: TenantId,
) => Effect.Effect<Role | null, never, Services>;

const decodeTenantId = Schema.decodeUnknownOption(TenantId);

// Finds who the caller is in the tenant of the URL, and refuses nobody: the gate does that. A
// malformed ID finds nothing, so it looks the same as a tenant of someone else.
export const membership = (findRole: FindRole): MiddlewareHandler<AppEnv, "/:tenantId/*"> =>
  middleware(
    async (c, next) => {
      const user = c.var.principal;
      const tenantId = Option.getOrNull(decodeTenantId(c.req.param("tenantId")));

      if (user !== undefined && tenantId !== null) {
        const role = await runEffect(c, findRole(user.userId, tenantId));

        if (role !== null) {
          c.set("membership", { tenantId, role });
        }
      }

      return next();
    },
    { tenant: findRole },
  );
