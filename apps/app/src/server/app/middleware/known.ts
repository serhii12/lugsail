import type { TypedResponse } from "hono";
import type { Input, MiddlewareHandler, RouterRoute } from "hono/types";
import { findTargetHandler } from "hono/utils/handler";

import type { AppEnv } from "../env.ts";
import type { ProblemBody } from "../problem.ts";
import type { FindRole } from "./membership.ts";

// `tenant` looks up the place in the tenant of the address. An action may rely on nothing in
// "public".
export type Area = "public" | "signed-in" | { readonly tenant: FindRole };

const known = new WeakMap<object, Area | null>();

// Hono types what `c.json` gives as a Response too, so a plain Response alone would take any answer.
type Untyped = Response & { readonly _data?: never };

// A handler without this mark counts as one that answers, and the route inventory asks for its
// action.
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
