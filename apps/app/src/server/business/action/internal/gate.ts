import { Effect, Predicate, Schema, SchemaIssue } from "effect";

import type { Action, Call, Caller, GateCode, Issue } from "../action.ts";
import { Refused } from "./refused.ts";

declare const APPROVED: unique symbol;

// Has no maker, so no door can build one from what a client sent.
export interface Approval {
  readonly [APPROVED]: true;
}

const isPerson = ({ door, signedInWith }: Caller): boolean =>
  door === "http" && signedInWith === "session";

const refusalOf = (action: Action, caller: Caller): GateCode | null => {
  if (!action.allowed.includes(caller.role)) {
    return "forbidden";
  }

  return action.confirm === true && !isPerson(caller) ? "needs-confirmation" : null;
};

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

const decode = <A extends Action>(
  { input: schema }: A,
  input: Schema.Json,
): Effect.Effect<A["input"]["Type"], Refused<GateCode>> =>
  isTooDeep(input)
    ? Effect.fail(
        new Refused("invalid-input", [
          { field: "", message: `Nested deeper than ${MAX_DEPTH} levels` },
        ]),
      )
    : Schema.decodeUnknownEffect(schema, { onExcessProperty: "error", errors: "all" })(input).pipe(
        Effect.mapError((error) => new Refused("invalid-input", issuesOf(error))),
      );

export const admit = <A extends Action>(
  action: A,
  call: Call,
  input: Schema.Json,
): Effect.Effect<A["input"]["Type"], Refused<GateCode>> =>
  Effect.flatMap(decode(action, input), (decoded) => {
    const code = refusalOf(action, call.caller);

    return code === null ? Effect.succeed(decoded) : Effect.fail(new Refused(code));
  });
