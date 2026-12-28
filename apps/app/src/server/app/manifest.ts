// The contract of the actions: each one joined to the one route that serves it. Start-up runs this,
// so a broken join fails there. The map script and the public documents read the same result.
import type { Hono } from "hono";
import type { RouterRoute } from "hono/types";

import {
  type Action,
  type Allowed,
  alwaysWrites,
  gateCodesOf,
  type WireSchema,
  wireSchemaOf,
} from "../business/action/action.ts";
import { type Served, servedBy } from "./door.ts";
import type { AppEnv } from "./env.ts";
import { type Guard, guardsOf, isRole } from "./guards.ts";
import { isMiddleware } from "./middleware/known.ts";
import type { FindRole } from "./middleware/membership.ts";
import { statusOf } from "./refusals.ts";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const METHODS: ReadonlyArray<Method> = ["GET", "POST", "PUT", "PATCH", "DELETE"];

// Where a request carries one input field.
export type Place =
  // In the address, under this name: userId in /members/{userId}.
  | { readonly in: "path"; readonly name: string }
  // In the query string, under the name of the field.
  | { readonly in: "query" }
  // In the JSON body, under the name of the field.
  | { readonly in: "body" };

interface Route {
  readonly method: Method;
  // As OpenAPI writes it: /api/v1/tenants/{tenantId}/members/{userId}.
  readonly path: string;
  // One place for each input field. A tenant of a role route is in the address, and no field.
  readonly fields: Readonly<Record<string, Place>>;
  // An empty JSON body still counts, so a route with no fields may read one.
  readonly body: boolean;
}

export interface ListedAction {
  readonly name: string;
  readonly does: string;
  readonly allowed: Allowed;
  readonly confirm: boolean;
  readonly once: boolean;
  readonly costs: boolean;
  readonly price: { readonly amount: number; readonly currency: string } | null;
  readonly records: string | null;
  // The action's own codes, then the gate's, each with its status.
  readonly refuses: ReadonlyArray<{ readonly code: string; readonly status: number }>;
  readonly input: WireSchema;
  readonly output: WireSchema;
  readonly route: Route;
}

// What another door needs to run an action as its route does.
export interface Runnable extends Pick<Served, "ready" | "path" | "query"> {
  // Finds the role of a user in a tenant. Null when the action asks for no role.
  readonly findRole: FindRole | null;
  // True for a GET. It takes no idempotency key.
  readonly readOnly: boolean;
}

export interface Manifest {
  // Sorted by name. An action with no route is not here.
  readonly actions: ReadonlyArray<ListedAction>;
  // How to run each of these actions, by name. It is never published.
  readonly runs: ReadonlyMap<string, Runnable>;
  // The actions that a page outside of /api runs. They are not in the contract.
  readonly pages: ReadonlyArray<
    Pick<ListedAction, "name" | "allowed"> & { readonly route: string }
  >;
  // "GET /api/health/live": the handlers that run no action, also outside of /api.
  readonly plain: ReadonlyArray<string>;
}

interface Found {
  readonly label: string;
  readonly route: RouterRoute;
  readonly action: Action;
  readonly served: Served;
  readonly guard: Guard;
}

type Readers = Served["query"];

// Everything in a query string is text, so a field there is a text, or a number that the door reads.
const readsAs = (
  reader: Readers[string],
  { $defs = {} }: WireSchema,
  field: WireSchema,
): boolean => {
  const name = /^#\/\$defs\/(.+)$/u.exec(field.$ref ?? "")?.[1] ?? "";
  const { type } = $defs[name] ?? field;

  return reader === Number ? type === "number" || type === "integer" : type === "string";
};

// A query field is read as its type says, and each one is named once.
const queryProblems = (
  label: string,
  served: Served,
  input: WireSchema,
  fields: Record<string, Place>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];

  for (const [field, reader] of Object.entries(served.query)) {
    if (Object.hasOwn(fields, field)) {
      problems.push(`${label}: ${field} comes from the address, and from the query string.`);
    }

    fields[field] = { in: "query" };
    const schema = input.properties?.[field];

    if (schema !== undefined && !readsAs(reader, input, schema)) {
      problems.push(`${label}: ${field} is read from the query as ${reader.name}, but it is not.`);
    }
  }

  return problems;
};

// Each input field must have one place, and the address must use each name once.
const placesOf = (method: Method, found: Found, input: WireSchema) => {
  const { label, action, served } = found;
  const names = new Set(Object.keys(input.properties ?? {}));
  const problems: Array<string> = [];
  const fields: Record<string, Place> = {};

  for (const [field, name] of served.path) {
    fields[field] = { in: "path", name };
  }

  problems.push(...queryProblems(label, served, input, fields));

  for (const field of names) {
    if (Object.hasOwn(fields, field)) {
      continue;
    }

    if (served.body) {
      fields[field] = { in: "body" };
    } else {
      problems.push(`${label}: ${field} has no place. Give it a path or query field, or a body.`);
    }
  }

  for (const field of Object.keys(fields)) {
    if (!names.has(field)) {
      problems.push(`${label}: ${field} is not an input of ${action.name}.`);
    }
  }

  return { fields, problems: [...problems, ...methodProblems(method, found, input)] };
};

// The tenant and the key are not fields of the input, and a GET has no body and no key.
const methodProblems = (
  method: Method,
  { label, action, served }: Found,
  { type, properties = {} }: WireSchema,
): ReadonlyArray<string> => {
  const isGet = method === "GET";

  const checks = [
    [type === "object", "the JSON Schema of the input must be one object, with its fields in it."],
    [
      !(isRole(action) && Object.hasOwn(properties, "tenantId")),
      "tenantId is the tenant of the address, so no input may take it.",
    ],
    [
      isGet || !Object.hasOwn(properties, "idempotencyKey"),
      "idempotencyKey is what a door calls the key of the call, so no input may take it.",
    ],
    [!(isGet && served.body), "a GET reads no body, so it may not use serveJson."],
    [!(isGet && action.once === true), "a GET takes no idempotency key, so it may not be once."],
  ] as const;

  return checks.flatMap(([holds, problem]) => (holds ? [] : [`${label}: ${problem}`]));
};

// Each name in the address is there once and gives one thing: a field, or the tenant of a role route.
// Counted as lists, because a set would hide a name that is there twice.
const addressProblems = ({ label, route, action, served }: Found): ReadonlyArray<string> => {
  const slots = [...route.path.matchAll(/:(\w+)/gu)].map(([, name = ""]) => name);
  const uses = [...served.path.values(), ...(isRole(action) ? ["tenantId"] : [])];

  return [...new Set([...slots, ...uses])].flatMap((name) => {
    const inPath = slots.filter((slot) => slot === name).length;
    const used = uses.filter((use) => use === name).length;

    if (used === 0) {
      return [`${label} does not use :${name}`];
    }

    if (inPath === 0) {
      return [`${label} has no :${name}`];
    }

    return inPath === 1 && used === 1
      ? []
      : [`${label} has :${name} ${inPath} times and uses it ${used} times. Both must be one.`];
  });
};

// Browsers and caches send a GET again as they like, and a token that may only read can send one too. So
// this holds for the pages as well.
const readProblems = ({ label, route, action }: Found): ReadonlyArray<string> =>
  route.method === "GET" && alwaysWrites(action)
    ? [
        `${label}: a GET only reads, so it may not run ${action.name}, which has records, once, costs, price or confirm.`,
      ]
    : [];

const methodOf = (method: string): Method | null =>
  METHODS.find((known) => known === method) ?? null;

const toListed = (action: Action, route: Route, input: WireSchema): ListedAction => ({
  name: action.name,
  does: action.does,
  allowed: action.allowed,
  confirm: action.confirm === true,
  once: action.once === true,
  costs: action.costs === true,
  price:
    action.price === undefined
      ? null
      : { amount: action.price.amount, currency: action.price.currency },
  records: action.records ?? null,
  // The door takes no idempotency key on a GET.
  refuses: [...new Set([...action.refuses, ...gateCodesOf(action, route.method !== "GET")])].map(
    (code) => ({ code, status: statusOf(code) }),
  ),
  input,
  output: wireSchemaOf(action.output),
  route,
});

const labelOf = ({ method, path }: RouterRoute): string => `${method} ${path}`;

const isApi = ({ path }: RouterRoute): boolean => path === "/api" || path.startsWith("/api/");

// Two handlers on one address, or one action on two routes.
const duplicatesOf = (
  api: ReadonlyArray<RouterRoute>,
  found: ReadonlyArray<Found>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];

  for (const [label, handlers] of Map.groupBy(api, labelOf)) {
    if (handlers.length > 1) {
      problems.push(`${label} has ${handlers.length} handlers. Only the first one answers.`);
    }
  }

  // OpenAPI takes /{id} and /{name} as one address, so both may not be in the document.
  for (const routes of Map.groupBy(found, ({ route }) =>
    route.path.replaceAll(/:\w+/gu, ":"),
  ).values()) {
    const paths = new Set(routes.map(({ route }) => route.path));

    if (paths.size > 1) {
      problems.push(`${[...paths].join(" and ")} are one address. Use the same names in both.`);
    }
  }

  for (const [name, routes] of Map.groupBy(found, ({ action }) => action.name)) {
    if (routes.length > 1) {
      const labels = routes.map(({ label }) => label).join(", ");

      problems.push(`${name} has ${routes.length} routes: ${labels}. An action has one route.`);
    }
  }

  return problems;
};

// A route of its own that holds only middleware. If that answers, no list would show it.
const unansweredOf = (routes: ReadonlyArray<RouterRoute>): ReadonlyArray<string> => {
  const answered = new Set(
    routes.flatMap((route) => (isMiddleware(route) ? [] : [labelOf(route)])),
  );

  const alone = routes.filter(
    (route) => isMiddleware(route) && route.method !== "ALL" && !answered.has(labelOf(route)),
  );

  return [...new Set(alone.map(labelOf))].map(
    (label) => `${label} has only middleware. A handler that answers may not be marked as one.`,
  );
};

const sortRoutes = (routes: ReadonlyArray<RouterRoute>) => {
  const guardOf = guardsOf(routes);
  const plain: Array<string> = [];
  const found: Array<Found> = [];

  for (const route of routes.filter((held) => !isMiddleware(held))) {
    const served = servedBy(route);
    const label = labelOf(route);

    if (served === undefined) {
      plain.push(label);
    } else {
      const { action } = served.ready;

      found.push({ label, route, action, served, guard: guardOf(label, route, action) });
    }
  }

  return { plain, found };
};

const listOf = (one: Found) => {
  const { label, route, action, served, guard } = one;
  const method = methodOf(route.method);

  if (method === null) {
    return { problems: [`${label}: an action answers ${METHODS.join(", ")} and nothing else.`] };
  }

  const input = wireSchemaOf(action.input);
  const { fields, problems } = placesOf(method, one, input);
  const path = route.path.replaceAll(/:(\w+)/gu, "{$1}");

  return {
    problems: [...addressProblems(one), ...problems],
    listed: toListed(action, { method, path, fields, body: served.body }, input),
    run: {
      ready: served.ready,
      path: served.path,
      query: served.query,
      findRole: guard.findRole,
      readOnly: method === "GET",
    },
  };
};

// Every problem of the join, with the route or the action named. Only the routes of /api are in the
// contract: a page may run an action again, and has the rules of its area.
export const manifestOf = (app: Pick<Hono<AppEnv>, "routes">): Manifest => {
  const { plain, found } = sortRoutes(app.routes);
  const api = app.routes.filter((route) => isApi(route) && !isMiddleware(route));
  const contract = found.filter(({ route }) => isApi(route));
  const joined = contract.map(listOf);

  const problems = [
    ...api
      .filter(({ method }) => method === "ALL")
      .map((route) => `${labelOf(route)} answers every method. Give it one method.`),
    ...unansweredOf(app.routes),
    ...duplicatesOf(api, contract),
    ...found.flatMap(({ guard }) => guard.problems),
    ...found.flatMap(readProblems),
    ...joined.flatMap((one) => one.problems),
  ];

  if (problems.length > 0) {
    throw new Error(
      `The routes and the actions do not match:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }

  return {
    actions: joined
      .flatMap(({ listed }) => (listed === undefined ? [] : [listed]))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    runs: new Map(
      joined.flatMap(({ run }) =>
        run === undefined ? [] : [[run.ready.action.name, run] as const],
      ),
    ),
    pages: found.flatMap(({ label, route, action: { name, allowed } }) =>
      isApi(route) ? [] : [{ name, allowed, route: label }],
    ),
    plain: plain.toSorted(),
  };
};
