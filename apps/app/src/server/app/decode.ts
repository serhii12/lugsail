// app: parse input once, at the boundary, into strong types.
// Unknown fields are rejected (mass assignment). Every bad field comes back in one 422.
//
// These are route middleware. The typed client sends each schema's encoded form (plain
// strings and numbers). Handlers read the decoded form with c.req.valid(). The 400, 415
// and 422 responses are part of each route's type, so the client sees them too.
import { Result, Schema } from "effect";
import type { Context, MiddlewareHandler } from "hono";
import type { JSONValue } from "hono/utils/types";

import { fieldIssues } from "../foundation/field-issues.ts";
import type { AppEnv } from "./env.ts";
import { middleware } from "./middleware/known.ts";
import { problem, problems } from "./problem.ts";

// What arrives on the wire: a query string record or a parsed JSON document. A query
// key sent twice arrives as a list.
type WireInput = Readonly<Record<string, string | ReadonlyArray<string>>> | JSONValue;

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

// Does not look inside: the gate checks every field, and its depth first.
export const AnyJson = Schema.declare((_value): _value is Schema.Json => true);

export const JsonObject = Schema.Record(Schema.String, AnyJson);

export type JsonObject = typeof JsonObject.Type;

const JSON_MEDIA_TYPE = /^application\/([\w.-]+\+)?json$/iu;

const MALFORMED = Symbol("malformed");

const decode = <S extends Decoder>(
  c: Context<AppEnv>,
  schema: S,
  input: WireInput,
): Decoded<S["Type"]> =>
  Result.match(
    Schema.decodeUnknownResult(schema, { errors: "all", onExcessProperty: "error" })(input),
    {
      onSuccess: (value) => ({ ok: true, value }),
      onFailure: ({ issue }) => ({ ok: false, response: problems.invalid(c, fieldIssues(issue)) }),
    },
  );

const unsupportedMediaType = (c: Context<AppEnv>) =>
  problem(c, { status: 415, code: "unsupported-media-type" });

type JsonRejected =
  | Invalid
  | ReturnType<typeof problems.malformedJson>
  | ReturnType<typeof unsupportedMediaType>;

// Every value of every key. c.req.query() keeps only the first value of a repeated key,
// so ?limit=1&limit=999 would pass as limit=1 while a proxy or log sees 999. A key sent
// twice stays a list here, and a schema that expects one string rejects it with a 422.
export const queryValues = (c: Context<AppEnv>): Record<string, string | ReadonlyArray<string>> =>
  Object.fromEntries(
    Object.entries(c.req.queries()).map(([key, values = []]) => [
      key,
      values.length > 1 ? values : (values[0] ?? ""),
    ]),
  );

// Query strings: every value is a string on the wire, so the schema decodes from strings.
export const validQuery = <S extends Decoder>(
  schema: S,
): MiddlewareHandler<AppEnv, string, Validated<"query", S>, Invalid> =>
  middleware(async (c, next) => {
    const decoded = decode(c, schema, queryValues(c));

    if (!decoded.ok) {
      return decoded.response;
    }

    c.req.addValidatedData("query", decoded.value);

    return next();
  });

// JSON bodies: a wrong media type is a 415, a body that does not parse is a 400.
export const validJson = <S extends Decoder>(
  schema: S,
): MiddlewareHandler<AppEnv, string, Validated<"json", S>, JsonRejected> =>
  middleware(async (c, next) => {
    const mediaType = (c.req.header("content-type") ?? "").split(";")[0]?.trim() ?? "";

    if (!JSON_MEDIA_TYPE.test(mediaType)) {
      return unsupportedMediaType(c);
    }

    const body = await c.req.json<JSONValue>().catch((): typeof MALFORMED => MALFORMED);

    if (body === MALFORMED) {
      return problems.malformedJson(c);
    }

    const decoded = decode(c, schema, body);

    if (!decoded.ok) {
      return decoded.response;
    }

    c.req.addValidatedData("json", decoded.value);

    return next();
  });
