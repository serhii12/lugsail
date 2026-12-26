import type { Hono } from "hono";

import { actionOf } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { isMiddleware } from "../../src/server/app/middleware/known.ts";
import type { Action } from "../../src/server/business/action/action.ts";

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
    .map((route) => ({ route: `${route.method} ${route.path}`, action: actionOf(route) }));

  const routes = new Set(handlers.map(({ route }) => route));
  const served = new Set(handlers.map(({ action }) => action));

  return [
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
