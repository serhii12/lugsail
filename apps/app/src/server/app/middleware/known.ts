import type { TypedResponse } from "hono";
import type { Input, MiddlewareHandler, RouterRoute } from "hono/types";
import { findTargetHandler } from "hono/utils/handler";

import type { AppEnv } from "../env.ts";
import type { ProblemBody } from "../problem.ts";
import type { FindRole } from "./membership.ts";

// What a middleware finds out about the caller, for the actions behind it: nothing that an action may
// rely on, who is signed in, or the place in the tenant of the address, which `tenant` looks up.
export type Area = "public" | "signed-in" | { readonly tenant: FindRole };

const known = new WeakMap<object, Area | null>();

// Hono types what `c.json` gives as a Response too, so a plain Response alone would take any answer.
type Untyped = Response & { readonly _data?: never };

// Marks a handler that only passes a request on, or refuses it. A handler without this mark counts as
// one that answers, and the route inventory asks for its action. A typed answer that is no problem
// does not compile.
export const middleware = <
  H extends MiddlewareHandler<AppEnv, string, Input, Untyped | TypedResponse<ProblemBody>>,
>(
  handler: H,
  area: Area | null = null,
): H => {
  known.set(handler, area);

  return handler;
};

type Route = Pick<RouterRoute, "handler">;

export const isMiddleware = ({ handler }: Route): boolean => known.has(findTargetHandler(handler));

export const areaOf = ({ handler }: Route): Area | null =>
  known.get(findTargetHandler(handler)) ?? null;
