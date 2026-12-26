// app: parse input once, at the boundary, into strong types.
// Unknown fields are rejected (mass assignment). Every bad field comes back in one 422.
//
// These are route middleware. The typed client sends each schema's encoded form (plain
// strings and numbers). Handlers read the decoded form with c.req.valid(). The 400, 415
// and 422 responses are part of each route's type, so the client sees them too.
import { Predicate, Schema } from "effect";
import type { Context, MiddlewareHandler } from "hono";
import type { JSONValue } from "hono/utils/types";

import type { AppEnv } from "./env.ts";
import { type FieldIssue, problem, problems } from "./problem.ts";

// What arrives on the wire: a query string record or a parsed JSON document. A query
// key sent twice arrives as a list.
type WireInput = Readonly<Record<string, string | ReadonlyArray<string>>> | JSONValue;

type IssuePath = ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;

// Inputs are records (a query string, a JSON object), never bare values.
type Decoder = Schema.ConstraintDecoder<object>;

type Validated<Target extends "json" | "query", S extends Decoder> = {
  in: { [K in Target]: S["Encoded"] };
  out: { [K in Target]: S["Type"] };
};

type Invalid = ReturnType<typeof problems.invalid>;

type Decoded<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly response: Invalid };

const JSON_MEDIA_TYPE = /^application\/([\w.-]+\+)?json$/iu;

const MALFORMED = Symbol("malformed");

const toField = (path: IssuePath): string =>
  (path ?? [])
    .map((segment) => String(Predicate.hasProperty(segment, "key") ? segment.key : segment))
    .join(".");

const decode = async <S extends Decoder>(
  c: Context<AppEnv>,
  schema: S,
  input: WireInput,
): Promise<Decoded<S["Type"]>> => {
  const standard = Schema.toStandardSchemaV1(schema, {
    parseOptions: { onExcessProperty: "error" },
  });

  const result = await standard["~standard"].validate(input);

  if (result.issues === undefined) {
    return { ok: true, value: result.value };
  }

  const errors: ReadonlyArray<FieldIssue> = result.issues.map((issue) => ({
    field: toField(issue.path),
    message: issue.message,
  }));

  return { ok: false, response: problems.invalid(c, errors) };
};

const unsupportedMediaType = (c: Context<AppEnv>) =>
  problem(c, {
    status: 415,
    type: "unsupported-media-type",
    title: "Send the body as application/json",
  });

type JsonRejected =
  | Invalid
  | ReturnType<typeof problems.malformedJson>
  | ReturnType<typeof unsupportedMediaType>;

// Every value of every key. c.req.query() keeps only the first value of a repeated key,
// so ?limit=1&limit=999 would pass as limit=1 while a proxy or log sees 999. A key sent
// twice stays a list here, and a schema that expects one string rejects it with a 422.
const queryValues = (c: Context<AppEnv>): Record<string, string | ReadonlyArray<string>> =>
  Object.fromEntries(
    Object.entries(c.req.queries()).map(([key, values = []]) => [
      key,
      values.length > 1 ? values : (values[0] ?? ""),
    ]),
  );

// Query strings: every value is a string on the wire, so the schema decodes from strings.
export const validQuery =
  <S extends Decoder>(
    schema: S,
  ): MiddlewareHandler<AppEnv, string, Validated<"query", S>, Invalid> =>
  async (c, next) => {
    const decoded = await decode(c, schema, queryValues(c));

    if (!decoded.ok) {
      return decoded.response;
    }

    c.req.addValidatedData("query", decoded.value);

    return next();
  };

// JSON bodies: a wrong media type is a 415, a body that does not parse is a 400.
export const validJson =
  <S extends Decoder>(
    schema: S,
  ): MiddlewareHandler<AppEnv, string, Validated<"json", S>, JsonRejected> =>
  async (c, next) => {
    const mediaType = (c.req.header("content-type") ?? "").split(";")[0]?.trim() ?? "";

    if (!JSON_MEDIA_TYPE.test(mediaType)) {
      return unsupportedMediaType(c);
    }

    const body = await c.req.json<JSONValue>().catch((): typeof MALFORMED => MALFORMED);

    if (body === MALFORMED) {
      return problems.malformedJson(c);
    }

    const decoded = await decode(c, schema, body);

    if (!decoded.ok) {
      return decoded.response;
    }

    c.req.addValidatedData("json", decoded.value);

    return next();
  };
