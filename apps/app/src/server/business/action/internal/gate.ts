import { Effect, Predicate, Schema, SchemaIssue } from "effect";

import type { Action, Call, Caller } from "../action.ts";

export type GateCode = "invalid-input" | "forbidden" | "needs-confirmation";

export interface Issue {
  readonly field: string;
  readonly message: string;
}

export interface Stopped {
  readonly code: GateCode;
  readonly issues: ReadonlyArray<Issue>;
}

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

const decode = <A extends Action>(
  { input: schema }: A,
  input: Schema.Json,
): Effect.Effect<A["input"]["Type"], Stopped> =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error", errors: "all" })(input).pipe(
    Effect.mapError((error) => ({ code: "invalid-input" as const, issues: issuesOf(error) })),
  );

export const admit = <A extends Action>(
  action: A,
  call: Call,
  input: Schema.Json,
): Effect.Effect<A["input"]["Type"], Stopped> =>
  Effect.flatMap(decode(action, input), (decoded) => {
    const code = refusalOf(action, call.caller);

    return code === null ? Effect.succeed(decoded) : Effect.fail({ code, issues: [] });
  });
