// What the middleware in front of a route finds out about the caller, and whether that is what the
// action of the route asks for.
import { Predicate } from "effect";
import { TrieRouter } from "hono/router/trie-router";
import type { RouterRoute } from "hono/types";

import type { Action } from "../business/action/action.ts";
import { type Area, areaOf } from "./middleware/known.ts";
import type { FindRole } from "./middleware/membership.ts";

export interface Guard {
  // Why the action would not work there, or would let in someone else.
  readonly problems: ReadonlyArray<string>;
  // Finds the role of a user in the tenant that a call names. Null when the action asks for no role.
  readonly findRole: FindRole | null;
}

export const isRole = (action: Action): boolean => Array.isArray(action.allowed);

const areaProblems = (
  label: string,
  action: Action,
  areas: ReadonlyArray<Area>,
): ReadonlyArray<string> => {
  const isPublic = areas.includes("public");
  const signedIn = areas.indexOf("signed-in");

  if (action.allowed === "anyone") {
    return isPublic && signedIn === -1
      ? []
      : [`${label}: anyone may call ${action.name}, so mount it in publicArea or pagesAt.`];
  }

  if (isPublic || signedIn === -1) {
    return [`${label}: ${action.name} needs someone signed in, so mount it in signedInArea.`];
  }

  return isRole(action) && areas.findLastIndex((area) => !Predicate.isString(area)) < signedIn
    ? [`${label}: ${action.name} asks for a role, so put membership() before it in signedInArea.`]
    : [];
};

const guardOf = (label: string, action: Action, areas: ReadonlyArray<Area>): Guard => {
  const finders = new Set(areas.flatMap((area) => (Predicate.isString(area) ? [] : [area.tenant])));

  const [findRole = null] = finders;

  return {
    problems: [
      ...areaProblems(label, action, areas),
      // Another door runs one of them, and nothing would say which one is right.
      ...(finders.size > 1
        ? [`${label} has ${finders.size} role finders before it. Leave one membership().`]
        : []),
    ],
    findRole: isRole(action) ? findRole : null,
  };
};

// Asks the router of Hono which middleware a request passes on the way to a route.
export const guardsOf = (routes: ReadonlyArray<RouterRoute>) => {
  const router = new TrieRouter<{ readonly index: number; readonly area: Area }>();

  for (const [index, route] of routes.entries()) {
    const area = areaOf(route);

    if (area !== null) {
      router.add(route.method, route.path, { index, area });
    }
  }

  return (label: string, route: RouterRoute, action: Action): Guard => {
    const areas = router
      .match(route.method, route.path)[0]
      .flatMap(([{ index, area }]) => (index < routes.indexOf(route) ? [area] : []));

    return guardOf(label, action, areas);
  };
};
