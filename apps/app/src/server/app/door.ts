import { Effect, Schema } from "effect";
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
import { validJson } from "./decode.ts";
import type { AppEnv } from "./env.ts";
import { refuse } from "./refusals.ts";
import { runAction } from "./run-effect.ts";
import type { Services } from "./services.ts";

const served = new WeakMap<object, Action>();

// The action behind a route, or undefined when the route is not made with `serve`.
export const actionOf = ({ handler }: Pick<RouterRoute, "handler">): Action | undefined =>
  served.get(findTargetHandler(handler));

// Does not look inside: the gate checks every field, and its depth first.
const AnyJson = Schema.declare((_value): _value is Schema.Json => true);

const JsonObject = Schema.Record(Schema.String, AnyJson);

type JsonObject = typeof JsonObject.Type;

const readJson = validJson(JsonObject);

const callOf = (c: Context<AppEnv>): Call => ({
  caller: {
    door: "http",
    user: c.var.principal ?? null,
    membership: c.var.membership ?? null,
  },
  approval: null,
  // A read is never saved, or a retry would show old data.
  idempotencyKey: isSafeMethod(c) ? null : (c.req.header("idempotency-key") ?? null),
  passesBotCheck: Effect.promise(() => c.var.botCheck?.(c) ?? Promise.resolve(true)),
  deadline: c.var.deadline,
});

// What a request brings: the values in its path, and the fields of its JSON body.
interface Sent {
  readonly path: Readonly<Record<string, string>>;
  readonly json: JsonObject;
}

type ActionInput = Readonly<Record<string, Schema.Json | undefined>>;

const jsonOf = (input: ActionInput): Schema.Json =>
  Object.fromEntries(
    Object.entries(input).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );

// A bad value in the path is an address that does not exist, the same as one that nobody uses.
const isBadPath = ({ path, json }: Sent, issues: ReadonlyArray<Issue>): boolean =>
  issues.some(({ field }) => Object.hasOwn(path, field) && !Object.hasOwn(json, field));

type Answer = Response | TypedResponse;

// How a route uses an action: what goes in, and which response the answer becomes.
interface Use<A extends Action, B extends Answer> {
  readonly input: (sent: Sent) => ActionInput;
  readonly respond: (c: Context<AppEnv>, output: A["output"]["Encoded"]) => B;
}

const answer = <A extends Action, R extends Services, B extends Answer>(
  c: Context<AppEnv>,
  ready: Ready<A, R>,
  { input, respond }: Use<A, B>,
  json: JsonObject,
) => {
  const call = callOf(c);
  const sent = { path: c.req.param(), json };

  c.set("holdsKey", call.idempotencyKey !== null);
  c.var.event.set("action", ready.action.name);

  return runAction(
    c,
    execute(ready, call, jsonOf(input(sent))).pipe(
      Effect.map((output) => respond(c, output)),
      Effect.catchTag("Refused", ({ code, issues, denied }) =>
        Effect.sync(() => {
          if (denied) {
            c.var.event.set("access_denied", code);
          }

          return isBadPath(sent, issues) ? refuse(c, "not-found") : refuse(c, code, issues);
        }),
      ),
    ),
  );
};

const NO_BODY: JsonObject = {};

// A route that runs an action and reads no body.
export const serve = <A extends Action, R extends Services, B extends Answer>(
  ready: Ready<A, R>,
  use: Use<A, B>,
) => {
  const handler = async (c: Context<AppEnv>) => answer(c, ready, use, NO_BODY);

  served.set(handler, ready.action);

  return handler;
};

// The same with a JSON body. The typed client then asks for the fields of the action.
export const serveJson = <A extends Action, R extends Services, B extends Answer>(
  ready: Ready<A, R>,
  use: Use<A, B>,
) => {
  const handler = async (
    c: Context<AppEnv, string, { in: { json: A["input"]["Encoded"] }; out: { json: JsonObject } }>,
  ) => {
    const refused = await readJson(c, () => Promise.resolve());

    return refused === undefined ? answer(c, ready, use, c.req.valid("json")) : refused;
  };

  served.set(handler, ready.action);

  return handler;
};
