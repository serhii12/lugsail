import { Effect, Predicate, Schema } from "effect";
import type { Context, TypedResponse } from "hono";
import type { RouterRoute } from "hono/types";
import { findTargetHandler } from "hono/utils/handler";

import {
  type Action,
  type Call,
  execute,
  type Issue,
  type Ready,
} from "../business/action/action.ts";
import { isSafeMethod } from "./browser.ts";
import { queryValues, validJson } from "./decode.ts";
import type { AppEnv } from "./env.ts";
import { refuse } from "./refusals.ts";
import { runAction } from "./run-effect.ts";
import type { Services } from "./services.ts";

interface Served {
  readonly action: Action;
  // The names in the address that the action gets as input.
  readonly addressNames: ReadonlySet<string>;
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
  // A read is never saved, or a retry would show old data.
  idempotencyKey: isSafeMethod(c) ? null : (c.req.header("idempotency-key") ?? null),
  passesBotCheck: Effect.promise(() => c.var.botCheck?.(c, action.name) ?? Promise.resolve(true)),
  deadline: c.var.deadline,
});

type Answer = Response | TypedResponse;

type Encoded<A extends Action> = A["input"]["Encoded"];

// For each input field that comes from the address, its name there.
type Path<A extends Action> = { readonly [Field in keyof Encoded<A>]?: string };

// The input fields that nothing in the address gives. An action with no input has none.
type Rest<A extends Action, P> = string extends keyof Encoded<A>
  ? never
  : Exclude<keyof Encoded<A>, keyof P>;

// How to read each field of the query string, where every value is text: String or Number. A route
// without a body names every field that is left, or it does not compile.
type Query<A extends Action, P> = {
  readonly [Field in Rest<A, P>]: NonNullable<Encoded<A>[Field]> extends number
    ? NumberConstructor
    : StringConstructor;
};

type NeedsQuery<A extends Action, P> = [Rest<A, P>] extends [never]
  ? { readonly query?: never }
  : { readonly query: Query<A, P> };

// What the typed client asks for.
type QueryInput<A extends Action, P> = [Rest<A, P>] extends [never]
  ? {}
  : { in: { query: { [Field in keyof Pick<Encoded<A>, Rest<A, P>>]: string } } };

// How a route uses an action. The input is the JSON body, and over it the fields that `path` takes
// from the address, so a body never replaces them.
interface Use<A extends Action, P extends Path<A>, B extends Answer> {
  readonly path?: P;
  readonly respond: (c: Context<AppEnv>, output: A["output"]["Encoded"]) => B;
}

const namesIn = (path: Readonly<Record<string, string | undefined>> = {}) =>
  new Map(Object.entries(path).map(([field, name = field]) => [field, name] as const));

const answer = <A extends Action, R extends Services, P extends Path<A>, B extends Answer>(
  c: Context<AppEnv>,
  ready: Ready<A, R>,
  { path, respond }: Use<A, P, B>,
  json: JsonObject,
) => {
  const call = callOf(c, ready.action);
  const address = new Map(Object.entries(c.req.param()));
  const fromPath = namesIn(path);

  const input = Object.fromEntries([
    ...Object.entries(json),
    ...[...fromPath].map(([field, name]) => [field, address.get(name) ?? null] as const),
  ]);

  // A bad value in the path is an address that does not exist, the same as one that nobody uses.
  const isBadPath = (issues: ReadonlyArray<Issue>): boolean =>
    issues.some(({ field }) => fromPath.has(field));

  c.set("holdsKey", call.idempotencyKey !== null);
  c.var.event.set("action", ready.action.name);

  return runAction(
    c,
    execute(ready, call, input).pipe(
      Effect.map((output) => respond(c, output)),
      Effect.catchTag("Refused", ({ code, issues, denied }) =>
        Effect.sync(() => {
          if (denied) {
            c.var.event.set("access_denied", code);
          }

          return isBadPath(issues) ? refuse(c, "not-found") : refuse(c, code, issues);
        }),
      ),
    ),
  );
};

type Readers = Readonly<Record<string, StringConstructor | NumberConstructor>>;

// A name that the route does not declare goes on as it is, and the gate refuses it.
const readQuery = (c: Context<AppEnv>, readers: Readers): JsonObject =>
  Object.fromEntries(
    Object.entries(queryValues(c)).map(([field, value]) => [
      field,
      Predicate.isString(value) && readers[field] === Number ? Number(value) : value,
    ]),
  );

// A route that runs an action and reads no body.
export const serve = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
>(
  ready: Ready<A, R>,
  use: Use<A, P, B> & NeedsQuery<A, P>,
) => {
  const readers: Readers | undefined = use.query;

  const handler = async (c: Context<AppEnv, string, QueryInput<A, P>>) =>
    answer(c, ready, use, readers === undefined ? {} : readQuery(c, readers));

  served.set(handler, {
    action: ready.action,
    addressNames: new Set(namesIn(use.path).values()),
  });

  return handler;
};

// The same with a JSON body. The typed client then asks for the fields that the address does not give.
export const serveJson = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
>(
  ready: Ready<A, R>,
  use: Use<A, P, B>,
) => {
  const handler = async (
    sent: Context<
      AppEnv,
      string,
      { in: { json: Omit<Encoded<A>, keyof P> }; out: { json: JsonObject } }
    >,
  ) => {
    // SAFETY: `in` exists only as a type, and tells the client what to send.
    const c = sent as Context<AppEnv, string, { out: { json: JsonObject } }>;
    const refused = await readJson(c, () => Promise.resolve());

    return refused === undefined ? answer(c, ready, use, c.req.valid("json")) : refused;
  };

  served.set(handler, {
    action: ready.action,
    addressNames: new Set(namesIn(use.path).values()),
  });

  return handler;
};
