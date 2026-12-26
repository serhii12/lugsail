import { Effect, Schema } from "effect";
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
} from "../business/action/action.ts";
import { isSafeMethod } from "./browser.ts";
import { validJson } from "./decode.ts";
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

// How a route uses an action. The input is the JSON body, and over it the fields that `path` and
// `query` take from the address, so a body never replaces them. Other names in the query string are
// ignored. Take a PublicId from `query`: Cloudflare's traces keep the path of a request.
interface Use<A extends Action, P extends Path<A>, Q extends Path<A>, B extends Answer> {
  readonly path?: P;
  readonly query?: Q;
  readonly respond: (c: Context<AppEnv>, output: A["output"]["Encoded"]) => B;
}

// What the typed client has to send in the query string.
type Query<Q> = [keyof Q] extends [never]
  ? {}
  : { query: { [Field in keyof Q as Q[Field] & string]: string } };

const namesIn = (path: Readonly<Record<string, string | undefined>> = {}) =>
  new Map(Object.entries(path).map(([field, name = field]) => [field, name] as const));

// A name that is sent twice has no one value, so no log or proxy can read another than the action.
const onlyValueOf = (c: Context<AppEnv>, name: string): string | null => {
  const [value = null, ...more] = c.req.queries(name) ?? [];

  return more.length === 0 ? value : null;
};

// Whoever has the PublicId may read what it names, and Cloudflare keeps the path of every request.
const refusePublicIdInPath = (action: Action, fields: Iterable<string>): void => {
  for (const field of fields) {
    if (action.allowed === "anyone" && holdsPublicId(action, field)) {
      throw new Error(
        `${action.name}: anyone may call it, and the PublicId "${field}" is all that it takes. The traces keep a path, so take it from the query string: query: { ${field}: "${field}" }.`,
      );
    }
  }
};

type Handler = Parameters<typeof served.set>[0];

const register = (
  handler: Handler,
  action: Action,
  fromPath: ReadonlyMap<string, string>,
): void => {
  refusePublicIdInPath(action, fromPath.keys());
  served.set(handler, { action, addressNames: new Set(fromPath.values()) });
};

const answer = <
  A extends Action,
  R extends Services,
  P extends Path<A>,
  Q extends Path<A>,
  B extends Answer,
>(
  c: Context<AppEnv>,
  ready: Ready<A, R>,
  { path, query, respond }: Use<A, P, Q, B>,
  json: JsonObject,
) => {
  const call = callOf(c, ready.action);
  const address = new Map(Object.entries(c.req.param()));
  const fromPath = namesIn(path);
  const fromQuery = namesIn(query);

  const input = Object.fromEntries([
    ...Object.entries(json),
    ...[...fromPath].map(([field, name]) => [field, address.get(name) ?? null] as const),
    ...[...fromQuery].map(([field, name]) => [field, onlyValueOf(c, name)] as const),
  ]);

  // A bad value in the address is an address that does not exist, the same as one that nobody uses.
  const isBadAddress = (issues: ReadonlyArray<Issue>): boolean =>
    issues.some(({ field }) => fromPath.has(field) || fromQuery.has(field));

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

          return isBadAddress(issues) ? refuse(c, "not-found") : refuse(c, code, issues);
        }),
      ),
    ),
  );
};

const NO_BODY: JsonObject = {};

// A route that runs an action and reads no body.
export const serve = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
  const Q extends Path<A> = {},
>(
  ready: Ready<A, R>,
  use: Use<A, P, Q, B>,
) => {
  const handler = async (sent: Context<AppEnv, string, { in: Query<Q> }>) => {
    // SAFETY: `in` exists only as a type, and tells the client what to send.
    const c = sent as Context<AppEnv, string>;

    return answer(c, ready, use, NO_BODY);
  };

  register(handler, ready.action, namesIn(use.path));

  return handler;
};

// The same with a JSON body. The typed client then asks for the fields that the address does not give.
export const serveJson = <
  A extends Action,
  R extends Services,
  B extends Answer,
  const P extends Path<A> = {},
  const Q extends Path<A> = {},
>(
  ready: Ready<A, R>,
  use: Use<A, P, Q, B>,
) => {
  const handler = async (
    sent: Context<
      AppEnv,
      string,
      { in: Query<Q> & { json: Omit<Encoded<A>, keyof P | keyof Q> }; out: { json: JsonObject } }
    >,
  ) => {
    // SAFETY: `in` exists only as a type, and tells the client what to send.
    const c = sent as Context<AppEnv, string, { out: { json: JsonObject } }>;
    const refused = await readJson(c, () => Promise.resolve());

    return refused === undefined ? answer(c, ready, use, c.req.valid("json")) : refused;
  };

  register(handler, ready.action, namesIn(use.path));

  return handler;
};
