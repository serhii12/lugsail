import { Predicate } from "effect";
import type { Hono } from "hono";
import type { RouterRoute } from "hono/types";

import type { MessageTree } from "../../scripts/message-rules.ts";
import { servedBy } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { isMiddleware } from "../../src/server/app/middleware/known.ts";
import type { Action } from "../../src/server/business/action/action.ts";

// Without its name in `path`, a value of the address reaches no action, and a body could name another
// row. The membership middleware takes the tenant, and the gate refuses a role action without it.
const addressProblems = (route: RouterRoute): ReadonlyArray<string> => {
  const found = servedBy(route);

  if (found === undefined) {
    return [];
  }

  const inAddress = new Set([...route.path.matchAll(/:(\w+)/gu)].map(([, name = ""]) => name));
  const { allowed } = found.action;

  const taken = Array.isArray(allowed)
    ? new Set([...found.path.values(), "tenantId"])
    : new Set(found.path.values());

  return [
    ...[...inAddress.difference(taken)].map((name) => `${route.path} does not use :${name}`),
    ...[...new Set(found.path.values()).difference(inAddress)].map(
      (name) => `${route.path} has no :${name}`,
    ),
  ];
};

// The codes of actions that have no plain text. Nobody fills a placeholder in the text of a code.
export const codesWithoutText = (
  actions: Iterable<Pick<Action, "refuses">>,
  texts: MessageTree,
): ReadonlyArray<string> =>
  [...actions]
    .flatMap(({ refuses }) => refuses)
    .filter((code) => {
      const text = Object.hasOwn(texts, code) ? texts[code] : undefined;

      return !Predicate.isString(text) || /[{}]/u.test(text);
    });

// What is wrong between the routes of an app and the actions of the product. `plain` names the
// routes that run no action on purpose. Looks at every handler, because the first one that answers
// ends the request, and at every method, because `all` answers them too.
export const routeProblems = (
  app: Hono<AppEnv>,
  actions: Iterable<Action>,
  plain: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const handlers = app.routes
    .filter((route) => !isMiddleware(route))
    .map((route) => ({
      route: `${route.method} ${route.path}`,
      action: servedBy(route)?.action,
      address: addressProblems(route),
    }));

  const routes = new Set(handlers.map(({ route }) => route));
  const served = new Set(handlers.map(({ action }) => action));

  return [
    ...handlers.flatMap(({ address }) => address),
    ...handlers.flatMap(({ route, action }) => {
      if (plain.has(route)) {
        return action === undefined ? [] : [`${route} runs an action, so it is not plain`];
      }

      return action === undefined ? [`${route} has a handler that runs no action`] : [];
    }),
    ...[...actions].flatMap((action) =>
      served.has(action) ? [] : [`${action.name} has no route`],
    ),
    ...[...plain].flatMap((route) => (routes.has(route) ? [] : [`${route} does not exist`])),
  ];
};
