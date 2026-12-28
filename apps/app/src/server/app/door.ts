import { Effect, Predicate, Schema } from "effect";
import type { Context, TypedResponse } from "hono";
import type { RouterRoute } from "hono/types";
import { findTargetHandler } from "hono/utils/handler";

import {
  type Action,
  type Call,
  execute,
  holdsPublicId,
  type Issue,
  type Ready,
  type Refused,
} from "../business/action/action.ts";
import type { IdempotencyStore } from "../business/idempotency/idempotency.ts";
import type { PaymentRequired } from "../business/payments/payments.ts";
import { isSafeMethod } from "./browser.ts";
import { queryValues, validJson } from "./decode.ts";
import type { AppEnv } from "./env.ts";
import { paymentProblem } from "./problem.ts";
import { refuse } from "./refusals.ts";
import { runAction } from "./run-effect.ts";
import type { Services } from "./services.ts";

// What a route runs, and where its address and query string give each input field.
export interface Served {
  readonly action: Action;
  // Each input field that the address gives, with the name it has there.
  readonly path: ReadonlyMap<string, string>;
  // How the door reads each input field from the query string.
  readonly query: Readers;
  // Whether the route reads a JSON body, which gives the other fields.
  readonly body: boolean;
}

const served = new WeakMap<object, Served>();

// What a route runs, or undefined when it is not made with `serve`.
export const servedBy = ({ handler }: Pick<RouterRoute, "handler">): Served | undefined =>
  served.get(findTargetHandler(handler));

// Does not look inside: the gate checks every field, and its depth first.
const AnyJson = Schema.declare((_value): _value is Schema.Json => true);

const JsonObject = Schema.Record(Schema.String, AnyJson);

type JsonObject = typeof JsonObject.Type;

const readJson = validJson(JsonObject);

const callOf = (c: Context<AppEnv>, action: Action): Call => ({
  caller: {
    door: "http",
    user: c.var.principal ?? null,
    membership: c.var.membership ?? null,
  },
  readOnly: isSafeMethod(c),
  // A read is never saved, or a retry would show old data.
  idempotencyKey: isSafeMethod(c) ? null : (c.req.header("idempotency-key") ?? null),
  passesBotCheck: Effect.promise(() => c.var.botCheck?.(c, action.name) ?? Promise.resolve(true)),
  // A page always sends this header, so that it still gets Checkout when there is another way to pay.
  payment: c.req.header("x-pay-with") === "checkout" ? { by: "checkout" } : null,
  deadline: c.var.deadline,
});

type Answer = Response | TypedResponse;

type Encoded<A extends Action> = A["input"]["Encoded"];

// For each input field that comes from the path, its name there.
type Path<A extends Action> = { readonly [Field in keyof Encoded<A>]?: string };

// The input fields that the path does not give. An action with no input has none.
type Rest<A extends Action, P> = string extends keyof Encoded<A>
  ? never
  : Exclude<keyof Encoded<A>, keyof P>;

// How to read a value of the query string, where everything is text. Only text and numbers fit there.
type Reader<Value> = [Value] extends [number]
  ? NumberConstructor
  : [Value] extends [string]
    ? StringConstructor
    : never;

// For each input field that comes from the query string, String or Number. It has the same name there.
type Query<A extends Action, P, Field extends PropertyKey> = {
  readonly [F in Field]: F extends Rest<A, P> ? Reader<NonNullable<Encoded<A>[F]>> : never;
};

// What the typed client sends in the query string.
type QueryInput<A extends Action, Field extends PropertyKey> = [Field] extends [never]
  ? {}
  : { query: { [F in keyof Pick<Encoded<A>, Extract<keyof Encoded<A>, Field>>]: string } };

// How a route uses an action. The input is the JSON body, and over it the fields that `path` and
// `query` take from the address, so a body never replaces them. Take a PublicId from `query`:
// Cloudflare's traces keep the path of a request.
interface Use<A extends Action, P extends Path<A>, B extends Answer> {
  readonly path?: P;
  readonly respond: (c: Context<AppEnv>, output: A["output"]["Encoded"]) => B;
}

const namesIn = (path: Readonly<Record<string, string | undefined>> = {}) =>
  new Map(Object.entries(path).map(([field, name = field]) => [field, name] as const));

type Readers = Readonly<Record<string, StringConstructor | NumberConstructor>>;

// A name that is sent twice stays a list, which no field in a query string accepts.
const readQuery = (c: Context<AppEnv>, readers: Readers): JsonObject =>
  Object.fromEntries(
    Object.entries(queryValues(c)).map(([field, value]) => [
      field,
      Predicate.isString(value) && readers[field] === Number ? Number(value) : value,
    ]),
  );

// Mail and ad services add their own names to a public link, so those are ignored there. Anywhere
// else the gate gets them and refuses them, because a wrong name is a mistake of the caller.
const inputOf = (
  { allowed }: Action,
  given: Iterable<readonly [string, Schema.Json]>,
  readers: Readers,
  sent: JsonObject,
): JsonObject => {
  const isFromQuery = (field: string) => Object.hasOwn(readers, field);
  const asked = Object.entries(sent);

  return Object.fromEntries([
    ...(allowed === "anyone" ? [] : asked.filter(([field]) => !isFromQuery(field))),
    ...[...given].filter(([field]) => !isFromQuery(field)),
    ...asked.filter(([field]) => isFromQuery(field)),
  ]);
};

// Whoever has the PublicId may read what it names, and Cloudflare keeps the path of every request.
const refusePublicIdInPath = (action: Action, fields: Iterable<string>): void => {
  for (const field of fields) {
    if (action.allowed === "anyone" && holdsPublicId(action, field)) {
      throw new Error(
        `${action.name}: anyone may call it, and the PublicId "${field}" is all that it takes. The traces keep a path, so take it from the query string: query: { ${field}: String }.`,
      );
    }
  }
};

const namesThing = (action: Action, field: string): boolean =>
  /^id$|Id$/u.test(field) || holdsPublicId(action, field);

type Handler = Parameters<typeof served.set>[0];

const register = (handler: Handler, action: Action, places: Omit<Served, "action">): void => {
  refusePublicIdInPath(action, places.path.keys());
  served.set(handler, { action, ...places });
};

const answer = <A extends Action, R extends Services, P extends Path<A>, B extends Answer>(
  c: Context<AppEnv>,
  ready: Ready<A, R>,
  { path, respond, query }: Use<A, P, B> & { readonly query?: Readers | undefined },
  json: JsonObject,
) => {
  const { action } = ready;
  const call = callOf(c, action);
  const address = new Map(Object.entries(c.req.param()));
  const fromPath = namesIn(path);

  const given = [
    ...Object.entries(json),
    ...[...fromPath].map(([field, name]) => [field, address.get(name) ?? null] as const),
  ];

  const input =
    query === undefined
      ? Object.fromEntries(given)
      : inputOf(action, given, query, readQuery(c, query));

  // A bad value in the path, or a bad ID in the query string, is an address that does not exist, the
  // same as one that nobody uses: not-found. Any other field there, such as `limit` or `after`, says
  // how to answer, so the caller learns what is wrong with it: invalid-input.
  const isBadAddress = (issues: ReadonlyArray<Issue>): boolean =>
    issues.some(
      ({ field }) =>
        fromPath.has(field) ||
        (query !== undefined && Object.hasOwn(query, field) && namesThing(action, field)),
    );

  c.set("holdsKey", call.idempotencyKey !== null);
  c.var.event.set("action", ready.action.name);

  const run: Effect.Effect<
    A["output"]["Encoded"],
    Refused | PaymentRequired,
    R | IdempotencyStore
  > = execute(ready, call, input);

  return runAction(
    c,
    run.pipe(
      Effect.map((output) => respond(c, output)),
      Effect.catchTags({
        PaymentRequired: ({ ask }) => Effect.sync(() => paymentProblem(c, ask)),
        Refused: (refused) =>
          Effect.sync(() => {
            if (refused.denied) {
              c.var.event.set("access_denied", refused.code);
            }

            if (refused.payFor !== null) {
              c.set("unpaidOrder", refused.payFor);
            }

            return isBadAddress(refused.issues)
              ? refuse(c, "not-found")
              : refuse(c, refused.code, refused);
          }),
      }),
    ),
  );
};

const NO_BODY: JsonObject = {};

// A route that runs an action and reads no body. So `query` names every field that `path` does not
// give, or it does not compile.
export const serve = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
>(
  ready: Ready<A, R>,
  use: Use<A, P, B> &
    ([Rest<A, P>] extends [never]
      ? { readonly query?: never }
      : { readonly query: Query<A, P, Rest<A, P>> }),
) => {
  const handler = async (c: Context<AppEnv, string, { in: QueryInput<A, Rest<A, P>> }>) =>
    answer(c, ready, use, NO_BODY);

  register(handler, ready.action, {
    path: namesIn(use.path),
    query: use.query ?? {},
    body: false,
  });

  return handler;
};

// The same with a JSON body, which gives the fields that `path` and `query` do not.
export const serveJson = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
  Field extends PropertyKey = never,
>(
  ready: Ready<A, R>,
  use: Use<A, P, B> & { readonly query?: Query<A, P, Field> },
) => {
  const handler = async (
    sent: Context<
      AppEnv,
      string,
      {
        in: QueryInput<A, Field> & { json: Omit<Encoded<A>, keyof P | Field> };
        out: { json: JsonObject };
      }
    >,
  ) => {
    // SAFETY: `in` exists only as a type, and tells the client what to send.
    const c = sent as Context<AppEnv, string, { out: { json: JsonObject } }>;
    const refused = await readJson(c, () => Promise.resolve());

    return refused === undefined ? answer(c, ready, use, c.req.valid("json")) : refused;
  };

  register(handler, ready.action, {
    path: namesIn(use.path),
    query: use.query ?? {},
    body: true,
  });

  return handler;
};
