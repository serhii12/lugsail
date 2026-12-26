import { Hono } from "hono";

import { MemberStore } from "../../business/members/members.ts";
import { members } from "../../business/members/ready.ts";
import { tenants } from "../../business/tenants/ready.ts";
import { serve, serveJson } from "../door.ts";
import type { AppEnv } from "../env.ts";
import { membership } from "../middleware/membership.ts";

export const tenantRoutes = new Hono<AppEnv>()
  .get(
    "/",
    serve(tenants.listTenants, {
      query: { after: String, limit: Number },
      respond: (c, page) => c.json(page, 200),
    }),
  )
  .post("/", serveJson(tenants.createTenant, { respond: (c, tenant) => c.json(tenant, 201) }))

  .use(
    "/:tenantId/*",
    membership((userId, tenantId) => MemberStore.use((store) => store.roleOf(userId, tenantId))),
  )
  .get("/:tenantId", serve(tenants.readTenant, { respond: (c, tenant) => c.json(tenant, 200) }))
  .patch(
    "/:tenantId",
    serveJson(tenants.renameTenant, { respond: (c, tenant) => c.json(tenant, 200) }),
  )
  .post("/:tenantId/leave", serve(members.leaveTenant, { respond: (c) => c.body(null, 204) }))

  .get(
    "/:tenantId/members",
    serve(members.listMembers, {
      query: { after: String, limit: Number },
      respond: (c, page) => c.json(page, 200),
    }),
  )
  .post(
    "/:tenantId/members",
    serveJson(members.addMember, { respond: (c, member) => c.json(member, 201) }),
  )
  .delete(
    "/:tenantId/members/:userId",
    serve(members.removeMember, {
      path: { userId: "userId" },
      respond: (c) => c.body(null, 204),
    }),
  )
  .post(
    "/:tenantId/owners",
    serveJson(members.addOwner, { respond: (c, member) => c.json(member, 201) }),
  )
  .delete(
    "/:tenantId/owners/:userId",
    serve(members.removeOwner, {
      path: { userId: "userId" },
      respond: (c) => c.body(null, 204),
    }),
  );
