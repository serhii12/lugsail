// The contract of the actions: each one joined to the one route that serves it. Start-up runs this,
// so a broken join fails there. The map script and the public documents read the same result.
import { Predicate, Schema, SchemaAST as AST } from "effect";
import type { Hono } from "hono";
import type { RouterRoute } from "hono/types";

import {
  type Action,
  type Allowed,
  gateCodesOf,
  type WireSchema,
  wireSchemaOf,
} from "../business/action/action.ts";
import { type Served, servedBy } from "./door.ts";
import type { AppEnv } from "./env.ts";
import { isMiddleware } from "./middleware/known.ts";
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

export interface Route {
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

export interface Manifest {
  // Sorted by name. An action with no route is not here.
  readonly actions: ReadonlyArray<ListedAction>;
  // "GET /api/health/live": the handlers that run no action.
  readonly plain: ReadonlyArray<string>;
}

interface Found {
  readonly label: string;
  readonly route: RouterRoute;
  readonly action: Action;
  readonly served: Served;
}

// The fields of the input as they arrive, so a query value is text or a number.
const fieldsOf = ({ input }: Action): ReadonlyArray<AST.PropertySignature> => {
  const ast = Schema.toEncoded(input).ast;

  return AST.isObjects(ast) ? ast.propertySignatures : [];
};

// The one value of a field, without the undefined of an optional field.
const valueOf = (ast: AST.AST): AST.AST => {
  if (!AST.isUnion(ast)) {
    return ast;
  }

  const parts = ast.types.filter((part) => !AST.isUndefined(part));
  const [only] = parts;

  return parts.length === 1 && only !== undefined ? valueOf(only) : ast;
};

const readsAs = (reader: StringConstructor | NumberConstructor, ast: AST.AST): boolean =>
  reader === Number
    ? AST.isNumber(ast)
    : AST.isString(ast) || (AST.isLiteral(ast) && Predicate.isString(ast.literal));

const isRole = (action: Action): boolean => Array.isArray(action.allowed);

// A query field is read as its type says, and each one is named once.
const queryProblems = (
  label: string,
  served: Served,
  signatures: ReadonlyArray<AST.PropertySignature>,
  fields: Record<string, Place>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];

  for (const [field, reader] of Object.entries(served.query)) {
    if (Object.hasOwn(fields, field)) {
      problems.push(`${label}: ${field} comes from the address, and from the query string.`);
    }

    fields[field] = { in: "query" };
    const signature = signatures.find(({ name }) => String(name) === field);

    if (signature !== undefined && !readsAs(reader, valueOf(signature.type))) {
      problems.push(`${label}: ${field} is read from the query as ${reader.name}, but it is not.`);
    }
  }

  return problems;
};

// Each input field must have one place, and the address must use each name once.
const placesOf = (label: string, method: Method, found: Found) => {
  const { action, served } = found;
  const signatures = fieldsOf(action);
  const names = new Set(signatures.map(({ name }) => String(name)));
  const problems: Array<string> = [];
  const fields: Record<string, Place> = {};

  for (const [field, name] of served.path) {
    fields[field] = { in: "path", name };
  }

  problems.push(...queryProblems(label, served, signatures, fields));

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

  return { fields, problems: [...problems, ...methodProblems(label, method, found, names)] };
};

// The tenant comes from the address, and a GET has no body.
const methodProblems = (
  label: string,
  method: Method,
  { action, served }: Found,
  names: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];

  if (isRole(action) && names.has("tenantId")) {
    problems.push(`${label}: tenantId is the tenant of the address, so no input may take it.`);
  }

  if (served.body && method === "GET") {
    problems.push(`${label}: a GET reads no body, so it may not use serveJson.`);
  }

  return problems;
};

// Each name in the address must give a field, except the tenant of a role route, and each field
// that a path gives must have its name there.
const addressProblems = (
  label: string,
  { route, action, served }: Found,
): ReadonlyArray<string> => {
  const inAddress = new Set([...route.path.matchAll(/:(\w+)/gu)].map(([, name = ""]) => name));
  const given = new Set(served.path.values());
  const taken = isRole(action) ? new Set([...given, "tenantId"]) : given;

  return [
    ...[...inAddress.difference(taken)].map((name) => `${label} does not use :${name}`),
    ...[...given.difference(inAddress)].map((name) => `${label} has no :${name}`),
  ];
};

const methodOf = (method: string): Method | null =>
  METHODS.find((known) => known === method) ?? null;

const toListed = (action: Action, route: Route): ListedAction => ({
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
  refuses: [...new Set([...action.refuses, ...gateCodesOf(action)])].map((code) => ({
    code,
    status: statusOf(code),
  })),
  input: wireSchemaOf(action.input),
  output: wireSchemaOf(action.output),
  route,
});

// Two handlers on one address, or one action on two routes.
const duplicatesOf = (
  api: Hono<AppEnv>["routes"],
  found: ReadonlyArray<Found>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const answers = Map.groupBy(api, (route) => `${route.method} ${route.path}`);

  for (const [label, handlers] of answers) {
    if (handlers.length > 1) {
      problems.push(`${label} has ${handlers.length} handlers. Only the first one answers.`);
    }
  }

  const byAction = Map.groupBy(found, ({ action }) => action.name);

  for (const [name, routes] of byAction) {
    if (routes.length > 1) {
      const labels = routes.map(({ label }) => label).join(", ");

      problems.push(`${name} has ${routes.length} routes: ${labels}. An action has one route.`);
    }
  }

  return problems;
};

// Every problem of the join, with the route or the action named. The `api` routes only: a page
// outside /api may reuse an action, and is not in the contract.
export const manifestOf = (app: Pick<Hono<AppEnv>, "routes">): Manifest => {
  const api = app.routes.filter((route) => !isMiddleware(route) && route.path.startsWith("/api/"));
  const problems: Array<string> = [];
  const plain: Array<string> = [];
  const found: Array<Found> = [];

  for (const route of api) {
    const label = `${route.method} ${route.path}`;
    const served = servedBy(route);

    if (route.method === "ALL") {
      problems.push(`${label} answers every method. Give it one method.`);
    }

    if (served === undefined) {
      plain.push(label);
    } else {
      found.push({ label, route, action: served.action, served });
    }
  }

  problems.push(...duplicatesOf(api, found));

  const actions: Array<ListedAction> = [];

  for (const one of found) {
    const { label, route, action, served } = one;
    const method = methodOf(route.method);

    if (method === null) {
      continue;
    }

    const placed = placesOf(label, method, one);

    problems.push(...addressProblems(label, one), ...placed.problems);

    actions.push(
      toListed(action, {
        method,
        path: route.path.replaceAll(/:(\w+)/gu, "{$1}"),
        fields: placed.fields,
        body: served.body,
      }),
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `The routes and the actions do not match:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }

  return {
    actions: actions.toSorted((a, b) => a.name.localeCompare(b.name)),
    plain: plain.toSorted(),
  };
};
