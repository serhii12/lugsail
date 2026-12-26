import { Effect, Predicate, Schema, SchemaIssue } from "effect";

import type {
  Action,
  Allowed,
  Anyone,
  Call,
  Caller,
  GateCode,
  Issue,
  Member,
  SignedIn,
} from "../action.ts";
import { Refused } from "./refused.ts";

declare const APPROVED: unique symbol;

// Has no maker, so no door can build one from what a client sent.
export interface Approval {
  readonly [APPROVED]: true;
}

export type CallerFor<A extends Allowed> = A extends "anyone"
  ? Anyone
  : A extends "signed-in"
    ? SignedIn
    : Member;

const deny = (code: GateCode) => Effect.fail(new Refused(code, [], true));

// Passes on only what `allowed` needs, so a public action cannot even see that someone signed in.
const identify = (
  allowed: Allowed,
  { door, user, membership }: Caller,
): Effect.Effect<CallerFor<Allowed>, Refused<GateCode>> => {
  if (allowed === "anyone") {
    return Effect.succeed({ door });
  }

  if (user === null) {
    return deny("unauthenticated");
  }

  if (allowed === "signed-in") {
    return Effect.succeed({ door, user });
  }

  return membership === null ? deny("not-found") : Effect.succeed({ door, user, membership });
};

const hasRole = (allowed: Allowed, { membership }: Caller): boolean =>
  Predicate.isString(allowed) || (membership !== null && allowed.includes(membership.role));

const isPerson = ({ door, user }: Caller): boolean =>
  door === "http" && user?.signedInWith === "session";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const issuesOf = (error: Schema.SchemaError): ReadonlyArray<Issue> =>
  formatIssues(error.issue).issues.map(({ path = [], message }) => ({
    field: path
      .map((part) => String(Predicate.hasProperty(part, "key") ? part.key : part))
      .join("."),
    message,
  }));

// Decoding recurses, so this holds even if a schema that nests without end gets past the rules.
const MAX_DEPTH = 32;

const isTooDeep = (input: Schema.Json): boolean => {
  let level: ReadonlyArray<Schema.Json> = [input];

  for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth += 1) {
    level = level.flatMap((value) =>
      Predicate.isObjectKeyword(value) ? Object.values(value) : [],
    );
  }

  return level.some(Predicate.isObjectKeyword);
};

const decode = (
  { input: schema }: Action,
  input: Schema.Json,
): Effect.Effect<object, Refused<GateCode>> =>
  isTooDeep(input)
    ? Effect.fail(
        new Refused("invalid-input", [
          { field: "", message: `Nested deeper than ${MAX_DEPTH} levels` },
        ]),
      )
    : Schema.decodeUnknownEffect(schema, { onExcessProperty: "error", errors: "all" })(input).pipe(
        Effect.mapError((error) => new Refused("invalid-input", issuesOf(error))),
      );

export interface Admitted {
  readonly caller: CallerFor<Allowed>;
  readonly input: object;
}

export const admit = (
  action: Action,
  { caller }: Call,
  input: Schema.Json,
): Effect.Effect<Admitted, Refused<GateCode>> =>
  Effect.gen(function* () {
    // First, so an outsider learns nothing about the tenant or the input.
    const known = yield* identify(action.allowed, caller);
    const decoded = yield* decode(action, input);

    if (!hasRole(action.allowed, caller)) {
      return yield* deny("forbidden");
    }

    if (action.confirm === true && !isPerson(caller)) {
      return yield* deny("needs-confirmation");
    }

    return { caller: known, input: decoded };
  });

export const checkBots = (
  { allowed, costs }: Action,
  { passesBotCheck }: Call,
): Effect.Effect<void, Refused<GateCode>> =>
  allowed === "anyone" && costs === true
    ? Effect.flatMap(passesBotCheck, (passed) => (passed ? Effect.void : deny("bot-check-failed")))
    : Effect.void;
