import type { MiddlewareHandler, RouterRoute } from "hono/types";
import { findTargetHandler } from "hono/utils/handler";

import type { AppEnv } from "../env.ts";

const known = new WeakSet<object>();

// Marks a handler that only passes a request on, or refuses it. A handler without this mark counts as
// one that answers, and the route inventory asks for its action.
export const middleware = <Path extends string>(
  handler: MiddlewareHandler<AppEnv, Path>,
): MiddlewareHandler<AppEnv, Path> => {
  known.add(handler);

  return handler;
};

export const isMiddleware = ({ handler }: Pick<RouterRoute, "handler">): boolean =>
  known.has(findTargetHandler(handler));
