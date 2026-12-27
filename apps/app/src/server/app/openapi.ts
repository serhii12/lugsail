// app: the OpenAPI 3.1 document of the actions. It is made from the manifest, so it lists what the
// routes serve and nothing else. The schemas are the ones the gate accepts, and every answer lists
// its codes, so a client can read each refusal from the document alone.
import { Predicate } from "effect";

import type { WireSchema } from "../business/action/action.ts";
import type { ListedAction, Place } from "./manifest.ts";
import { STATUS } from "./refusals.ts";

export interface Texts {
  readonly problems: Readonly<Record<string, string>>;
}

export interface About extends Texts {
  readonly name: string;
  readonly signedIn: boolean;
}

// A value of the document. A schema of the action is one of these too.
export type Json = boolean | number | string | null | ReadonlyArray<Json> | JsonObject | WireSchema;

export interface JsonObject {
  readonly [key: string]: Json;
}

// Schemas of the document, by the name that an action and its side give them.
type Components = Record<string, Json>;

type Requirement = Readonly<Record<string, ReadonlyArray<string>>>;

const LOCAL = "#/$defs/";

// The published name of a definition: rename_tenant.input.Tenant. A name that is taken fails.
const define = (components: Components, name: string, schema: Json): void => {
  if (Object.hasOwn(components, name)) {
    throw new Error(`${name} is a schema twice. Rename one of the definitions.`);
  }

  components[name] = schema;
};

const refTo = (ref: string, prefix: string): string => {
  if (!ref.startsWith(LOCAL)) {
    throw new Error(`${ref} is not a local definition.`);
  }

  return `#/components/schemas/${prefix}.${ref.slice(LOCAL.length)}`;
};

// Every $ref of a schema points at the components, under the name of its action and side.
const rewriteRefs = (value: Json, prefix: string): Json => {
  if (Array.isArray(value)) {
    return value.map((held) => rewriteRefs(held, prefix));
  }

  if (value === null || Predicate.isString(value) || Predicate.isNumber(value)) {
    return value;
  }

  if (Predicate.isBoolean(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, held]) =>
      key === "$ref" && Predicate.isString(held)
        ? [key, refTo(held, prefix)]
        : [key, rewriteRefs(held, prefix)],
    ),
  );
};

// The definitions of one side of an action go to the components, under the action's name. A field
// refers to them from the root of its side, so they are all in place before a field is written.
const definitionsOf = (
  components: Components,
  action: string,
  side: "input" | "output",
  schema: WireSchema,
): void => {
  for (const [key, definition] of Object.entries(schema.$defs ?? {})) {
    define(components, `${action}.${side}.${key}`, rewriteRefs(definition, `${action}.${side}`));
  }
};

const sideOf = (
  components: Components,
  action: string,
  side: "input" | "output",
  schema: WireSchema,
): Json => {
  definitionsOf(components, action, side, schema);

  const { $defs: _defs, ...root } = schema;

  return rewriteRefs(root, `${action}.${side}`);
};

const requiredOf = (input: WireSchema): ReadonlyArray<string> => input.required ?? [];

const propertyOf = (input: WireSchema, field: string): WireSchema =>
  input.properties?.[field] ?? {};

const securityOf = (action: ListedAction, signedIn: boolean): ReadonlyArray<Requirement> => {
  if (action.allowed !== "anyone") {
    return [{ bearer: [] }];
  }

  if (!action.costs) {
    return [{}];
  }

  return signedIn ? [{}, { bearer: [] }] : [{}];
};

const parameterOf = (
  action: ListedAction,
  [field, place]: readonly [string, Place],
): JsonObject | undefined => {
  if (place.in === "body") {
    return undefined;
  }

  const schema = rewriteRefs(propertyOf(action.input, field), `${action.name}.input`);
  const name = place.in === "path" ? place.name : field;
  const required = place.in === "path" || requiredOf(action.input).includes(field);

  return { name, in: place.in, required, schema, "x-field": field };
};

const headersOf = (action: ListedAction): ReadonlyArray<JsonObject> => {
  const codes = new Set(action.refuses.map(({ code }) => code));
  const headers: JsonObject[] = [];

  if (action.once) {
    headers.push({
      name: "idempotency-key",
      in: "header",
      required: true,
      schema: { type: "string" },
    });
  }

  if (codes.has("bot-check-failed")) {
    headers.push({
      name: "cf-turnstile-response",
      in: "header",
      required: true,
      schema: { type: "string" },
    });
  }

  if (codes.has("payment-required")) {
    headers.push({
      name: "x-pay-with",
      in: "header",
      required: false,
      schema: { enum: ["checkout"] },
    });
  }

  return headers;
};

const bodyOf = (action: ListedAction): JsonObject | undefined => {
  if (!action.route.body) {
    return undefined;
  }

  const names = Object.entries(action.route.fields)
    .filter(([, place]) => place.in === "body")
    .map(([field]) => field);

  const required = names.filter((field) => requiredOf(action.input).includes(field));

  const properties = Object.fromEntries(
    names.map((field) => [
      field,
      rewriteRefs(propertyOf(action.input, field), `${action.name}.input`),
    ]),
  );

  const schema: JsonObject = { type: "object", properties, additionalProperties: false };

  return {
    required: true,
    content: {
      "application/json": {
        schema: required.length === 0 ? schema : { ...schema, required },
      },
    },
  };
};

// The body of a refusal. Its code is one of `codes`, and its status is `status` when one is named.
const problemSchema = (codes: ReadonlyArray<string>, status?: number): JsonObject => ({
  type: "object",
  required: ["type", "status", "code", "errors", "traceId"],
  properties: {
    type: { type: "string" },
    status: status === undefined ? { type: "integer" } : { const: status },
    code: { enum: codes },
    errors: { type: ["array", "null"] },
    traceId: { type: "string" },
  },
});

const textOf = (texts: Texts, code: string): string => {
  const text = texts.problems[code];

  if (text === undefined) {
    throw new Error(`${code} has no text in messages/en.json.`);
  }

  return text;
};

// One response per status that the action can refuse with, and a default for every other code.
const errorsOf = (action: ListedAction, texts: Texts): JsonObject => {
  const statuses = [...new Set(action.refuses.map(({ status }) => status))].toSorted(
    (a, b) => a - b,
  );

  const answers: Record<string, JsonObject> = {};

  for (const status of statuses) {
    const refusals = action.refuses.filter((refusal) => refusal.status === status);
    const codes = refusals.map(({ code }) => code);

    answers[String(status)] = {
      description: codes.map((code) => textOf(texts, code)).join(" "),
      content: { "application/problem+json": { schema: problemSchema(codes, status) } },
    };
  }

  const listed = new Set(action.refuses.map(({ code }) => code));
  const rest = Object.keys(STATUS).filter((code) => !listed.has(code));

  return {
    ...answers,
    default: {
      description: "Any other refusal of the API.",
      content: { "application/problem+json": { schema: problemSchema(rest) } },
    },
  };
};

const successOf = (action: ListedAction, components: Components): JsonObject => {
  if (action.output.type === "null") {
    return { description: "Done. No body comes back." };
  }

  return {
    description: "The answer of the action.",
    content: {
      "application/json": { schema: sideOf(components, action.name, "output", action.output) },
    },
  };
};

const operationOf = (action: ListedAction, components: Components, about: About): JsonObject => {
  definitionsOf(components, action.name, "input", action.input);

  const parameters: JsonObject[] = [];

  for (const entry of Object.entries(action.route.fields)) {
    const parameter = parameterOf(action, entry);

    if (parameter !== undefined) {
      parameters.push(parameter);
    }
  }

  // The tenant of a role route comes from the address, and is no field of the input.
  const named = new Set(
    Object.values(action.route.fields).flatMap((place) =>
      place.in === "path" ? [place.name] : [],
    ),
  );

  for (const [, name = ""] of action.route.path.matchAll(/\{(\w+)\}/gu)) {
    if (!named.has(name)) {
      parameters.push({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
        description: "The tenant of the address. It is no field of the input.",
      });
    }
  }

  const operation = {
    operationId: action.name,
    summary: action.does,
    security: securityOf(action, about.signedIn),
    parameters: [...parameters, ...headersOf(action)],
    responses: { "2XX": successOf(action, components), ...errorsOf(action, about) },
    "x-action": {
      allowed: action.allowed,
      confirm: action.confirm,
      once: action.once,
      costs: action.costs,
      price: action.price,
      refuses: action.refuses.map(({ code, status }) => ({
        code,
        status,
        text: textOf(about, code),
      })),
    },
  };

  const body = bodyOf(action);

  return body === undefined ? operation : { ...operation, requestBody: body };
};

const usesBearer = (actions: ReadonlyArray<ListedAction>, signedIn: boolean): boolean =>
  actions.some((action) =>
    securityOf(action, signedIn).some((rule) => Object.hasOwn(rule, "bearer")),
  );

// The document of the actions. The version is the first 12 hex characters of the manifest's hash.
export const openApiOf = (
  actions: ReadonlyArray<ListedAction>,
  about: About,
  version: string,
): string => {
  const components: Components = {};
  const paths: Record<string, JsonObject> = {};

  for (const action of actions) {
    const path = action.route.path;
    const method = action.route.method.toLowerCase();

    paths[path] = { ...paths[path], [method]: operationOf(action, components, about) };
  }

  const securitySchemes: JsonObject = usesBearer(actions, about.signedIn)
    ? { bearer: { type: "http", scheme: "bearer" } }
    : {};

  return `${JSON.stringify(
    {
      openapi: "3.1.2",
      info: { title: about.name, version },
      paths,
      components: { schemas: components, securitySchemes },
    },
    null,
    2,
  )}\n`;
};
