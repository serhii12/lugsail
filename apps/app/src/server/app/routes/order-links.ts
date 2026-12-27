import { Hono } from "hono";

import { orders } from "../../business/orders/ready.ts";
import { serveJson } from "../door.ts";
import type { AppEnv } from "../env.ts";

export const orderLinkRoutes = new Hono<AppEnv>().post(
  "/",
  serveJson(orders.resendLinks, { respond: (c, sent) => c.json(sent, 200) }),
);
