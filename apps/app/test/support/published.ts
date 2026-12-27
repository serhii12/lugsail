import { Ajv2020 } from "ajv/dist/2020.js";
import type { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { jsonOf } from "./http.ts";
import { testEnv } from "./server.ts";

interface Schema {
  readonly type?: string;
  readonly pattern?: string;
  readonly format?: string;
  readonly $ref?: string;
  readonly required?: ReadonlyArray<string>;
  readonly properties?: Readonly<Record<string, Schema>>;
}

interface Answer {
  readonly description?: string;
  readonly content?: Readonly<Record<string, { readonly schema: Schema }>>;
}

interface Parameter {
  readonly name: string;
  readonly in: string;
  readonly required: boolean;
  readonly schema: Schema;
}

export interface Operation {
  readonly operationId: string;
  readonly parameters: ReadonlyArray<Parameter>;
  readonly requestBody?: {
    readonly required: boolean;
    readonly content: { readonly "application/json": { readonly schema: Schema } };
  };
  readonly responses: Readonly<Record<string, Answer>>;
  readonly security: ReadonlyArray<Readonly<Record<string, ReadonlyArray<string>>>>;
  readonly "x-action": {
    readonly allowed: string | ReadonlyArray<string>;
    readonly costs: boolean;
    readonly refuses: ReadonlyArray<{ readonly code: string; readonly status: number }>;
  };
}

export interface Published {
  readonly info: { readonly version: string };
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
  readonly components: { readonly schemas: Readonly<Record<string, Schema>> };
}

// Knows each keyword of 2020-12. A format only describes a value there, and proves nothing.
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });

export const readPublished = async (
  app: Hono<AppEnv>,
  env: Partial<HostEnv> = {},
): Promise<Published> =>
  jsonOf<Published>(await app.request("/api/openapi.json", {}, { ...testEnv(), ...env }));

export const operationsOf = ({ paths }: Published): ReadonlyArray<Operation> =>
  Object.values(paths).flatMap((methods) => Object.values(methods));

export const operationOf = (document: Published, name: string): Operation => {
  const found = operationsOf(document).find(({ operationId }) => operationId === name);

  if (found === undefined) {
    throw new Error(`${name} is not in the document`);
  }

  return found;
};

// As OpenAPI 3.1.2 picks it: the exact status, then the range, then the default.
const answerFor = ({ responses }: Operation, status: number): Answer | undefined =>
  responses[String(status)] ?? responses[`${String(status).charAt(0)}XX`] ?? responses["default"];

const typeOf = ({ headers }: Response): string =>
  (headers.get("content-type") ?? "").replace(/;.*$/u, "");

// What does not fit between an answer and the document. Empty when all of it does.
export const misfits = async (
  document: Published,
  name: string,
  response: Response,
): Promise<ReadonlyArray<string>> => {
  const { content } = answerFor(operationOf(document, name), response.status) ?? {};
  const text = await response.text();
  const type = typeOf(response);

  // A 204 never has a body, whatever the document says about its range.
  if (content === undefined || response.status === 204) {
    return text === "" ? [] : [`${response.status} has a body that is not documented`];
  }

  const schema = content[type]?.schema;

  if (schema === undefined) {
    return [`${response.status} is ${type}, which is not documented`];
  }

  // The references start at the root of the document.
  const isValid = ajv.compile({ ...schema, components: document.components });

  return isValid(JSON.parse(text))
    ? []
    : (isValid.errors ?? []).map(
        ({ instancePath, message }) => `${response.status} ${instancePath} ${String(message)}`,
      );
};
