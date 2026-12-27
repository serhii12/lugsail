import { Hono } from "hono";

import { orders } from "../../business/orders/ready.ts";
import { serve, serveJson } from "../door.ts";
import type { AppEnv } from "../env.ts";

export const orderRoutes = new Hono<AppEnv>()
  .get(
    "/",
    serve(orders.readOrder, {
      query: { id: String },
      respond: (c, order) => c.json(order, 200),
    }),
  )
  .post("/links", serveJson(orders.resendLinks, { respond: (c, sent) => c.json(sent, 200) }));
