// Actions: everything a caller can do in the product, and the one gate that every call passes.
import { type Effect, Schema } from "effect";

import type { UserId } from "../auth/auth.ts";
import { bind, type Implemented, type Ready, type Runs, start } from "./internal/bind.ts";
import { declare, type OnlyKnown } from "./internal/declare.ts";
import type { Approval } from "./internal/gate.ts";
import type { Refused } from "./internal/refused.ts";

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

export interface Action {
  // verb_noun, such as rename_tenant.
  readonly name: string;
  // One plain sentence for a reader who does not know the code.
  readonly does: string;
  readonly allowed: ReadonlyArray<Role>;
  // Set when only a person may do this. Software needs an approval.
  readonly confirm?: true;
  // A struct with named fields, where every text and list has a maximum.
  readonly input: Schema.ConstraintDecoder<object>;
  readonly output: Schema.Constraint;
  // The reasons this action itself can say no. The gate adds its own.
  readonly refuses: ReadonlyArray<string>;
  // The audit event that the change writes.
  readonly records?: string;
}

// The input of an action that needs none. Schema.Struct({}) would accept any value.
export const noInput = Schema.Record(Schema.String, Schema.Never);

// Every reason the gate can say no, before the action runs.
export type GateCode =
  // The input has a wrong, missing or unknown field.
  | "invalid-input"
  // The caller's role is not on the action's list.
  | "forbidden"
  // Only a person in a signed-in browser may do this, and the caller is software.
  | "needs-confirmation";

// One bad field of an invalid input.
export interface Issue {
  readonly field: string;
  readonly message: string;
}

// A no that the caller may see: a code, and the bad fields when the code is invalid-input.
export { Refused } from "./internal/refused.ts";

// Declares an action.
export const action = <const A extends Action>(declared: A & OnlyKnown<A>): A => declare(declared);

// Every action declared so far. The system map compares it with what the features list.
export { declaredActions } from "./internal/declare.ts";

// Joins the actions of a feature to the functions that run them. It does not compile when one is
// missing, returns the wrong output or refuses with an undeclared code.
export const implement = <As extends Readonly<Record<string, Action>>, Rs extends Runs<As>>(
  actions: As,
  runs: Rs,
): Implemented<As, Rs> => bind(actions, runs);

// Runs an action, and is the only way to. It checks the input, then the role, then that a person
// decided.
export const execute = <A extends Action, R>(
  ready: Ready<A, R>,
  call: Call,
  input: Schema.Json,
): Effect.Effect<A["output"]["Type"], Refused<A["refuses"][number] | GateCode>, R> =>
  start(ready, call, input);
