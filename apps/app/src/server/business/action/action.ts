// Actions: everything a caller can do in the product, and the one gate that every call passes.
import { Data, Effect, Schema } from "effect";

import type { UserId } from "../auth/principal.ts";
import { ADMIT, bind } from "./internal/bind.ts";
import type { Approval, GateCode, Issue, Stopped } from "./internal/gate.ts";

export type Role = "owner" | "admin" | "member";

// How a call came in: a person in the app, an agent, or a command line.
export type Door = "http" | "mcp" | "cli";

// A session is a person in a browser. A token is software, whoever owns it.
export type SignIn = "session" | "token";

export interface Caller {
  readonly userId: UserId;
  readonly tenantId: string;
  readonly role: Role;
  readonly door: Door;
  readonly signedInWith: SignIn;
}

export interface Call {
  readonly caller: Caller;
  // A person's yes that the server checked before this call. Nothing can make one yet.
  readonly approval: Approval | null;
  // Reaches the run function as it is. The gate does not replay an earlier answer.
  readonly idempotencyKey: string | null;
}

export interface Action<
  In extends Schema.ConstraintDecoder<object> = Schema.ConstraintDecoder<object>,
  Out extends Schema.Constraint = Schema.Constraint,
  Code extends string = string,
> {
  // verb_noun, such as rename_tenant.
  readonly name: string;
  // One plain sentence for a reader who does not know the code.
  readonly does: string;
  readonly allowed: ReadonlyArray<Role>;
  // Set when only a person may do this. Software needs an approval.
  readonly confirm?: true;
  readonly input: In;
  readonly output: Out;
  // The reasons this action itself can say no. The gate adds its own.
  readonly refuses: ReadonlyArray<Code>;
  // The audit event that the change writes.
  readonly records?: string;
}

// The input of an action that needs none. Schema.Struct({}) would accept any value.
export const noInput = Schema.Record(Schema.String, Schema.Never);

// A no that the caller may see.
export class Refused<Code extends string = string> extends Data.TaggedError("Refused") {
  readonly code: Code;
  // The bad fields, when the code is invalid-input.
  readonly issues: ReadonlyArray<Issue>;

  constructor(code: Code, issues: ReadonlyArray<Issue> = []) {
    super();
    this.code = code;
    this.issues = issues;
  }
}

export type Run<A extends Action, R> = (
  call: Call,
  input: A["input"]["Type"],
) => Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number]>, R>;

// An action joined to its code. Only `execute` can run it.
export interface Ready<A extends Action, R> {
  readonly action: A;
  readonly [ADMIT]: (
    call: Call,
    input: Schema.Json,
  ) => Effect.Effect<ReturnType<Run<A, R>>, Stopped>;
}

// Declares an action.
export const action = <
  In extends Schema.ConstraintDecoder<object>,
  Out extends Schema.Constraint,
  const Code extends string,
>(
  declared: Action<In, Out, Code>,
): Action<In, Out, Code> => declared;

export type Actions = Readonly<Record<string, Action>>;

export type Runs<As extends Actions> = {
  readonly [K in keyof As]: Run<As[K], unknown>;
};

type Services<F> = F extends (...args: never) => Effect.Effect<unknown, unknown, infer R>
  ? R
  : never;

export type Implemented<As extends Actions, Rs extends Runs<As>> = {
  readonly [K in keyof As]: Ready<As[K], Services<Rs[K]>>;
};

// Joins every action of a feature to its run function. Stops the start-up when an action breaks a
// rule for names, sentences or inputs.
export const implement = <As extends Actions, Rs extends Runs<As>>(
  actions: As,
  runs: Rs,
): Implemented<As, Rs> => bind(actions, runs);

// Runs an action. Checks the input, then the role, then that a person decided. There is no other way in.
export const execute = <A extends Action, R>(
  ready: Ready<A, R>,
  call: Call,
  input: Schema.Json,
): Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number] | GateCode>, R> =>
  ready[ADMIT](call, input).pipe(
    Effect.mapError(({ code, issues }) => new Refused(code, issues)),
    Effect.flatten,
  );
