// app: who the client is signed in as. The client calls this to decide what to show.
import { Hono } from "hono";

import type { AppEnv } from "../env.ts";
import { problems } from "../problem.ts";

export const meRoutes = new Hono<AppEnv>().get("/", (c) => {
  const principal = c.var.principal;

  if (principal === undefined) {
    return problems.unauthenticated(c);
  }

  return c.json({ userId: String(principal.userId) }, 200);
});
