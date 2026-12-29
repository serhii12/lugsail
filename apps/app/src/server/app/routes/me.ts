import { Hono } from "hono";

import type { AppEnv } from "../env.ts";
import { problems } from "../problem.ts";

export const meRoutes = new Hono<AppEnv>().get("/", (c) => {
  const principal = c.var.principal;

  if (principal === undefined) {
    return problems.unauthenticated(c);
  }

  const { userId, agent } = principal;
  const clientId = agent?.clientId ?? null;

  return c.json(
    {
      userId: String(userId),
      agent:
        agent === null
          ? null
          : { clientId: clientId === null ? null : String(clientId), may: agent.may },
    },
    200,
  );
});
