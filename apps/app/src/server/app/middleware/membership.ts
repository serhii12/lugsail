import { type Effect, Option, Schema } from "effect";
import type { Context, MiddlewareHandler } from "hono";

import type { Membership, Role } from "../../business/action/action.ts";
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

// The place of the caller in the tenant that a call names, for either door. It refuses nobody: the gate
// does that. A malformed ID finds nothing, so it looks the same as a tenant of someone else.
export const placeIn = async (
  c: Context<AppEnv>,
  findRole: FindRole,
  sentId: Schema.Json | undefined,
): Promise<Membership | null> => {
  const user = c.var.principal;
  const tenantId = Option.getOrNull(decodeTenantId(sentId));

  if (user === undefined || tenantId === null) {
    return null;
  }

  const role = await runEffect(c, findRole(user.userId, tenantId));

  return role === null ? null : { tenantId, role };
};

// Finds who the caller is in the tenant of the URL.
export const membership = (findRole: FindRole): MiddlewareHandler<AppEnv, "/:tenantId/*"> =>
  middleware(
    async (c, next) => {
      const place = await placeIn(c, findRole, c.req.param("tenantId"));

      if (place !== null) {
        c.set("membership", place);
      }

      return next();
    },
    { tenant: findRole },
  );
