// Actions: everything a caller can do in the product, and the one gate that every call passes.
import { type Effect, Schema } from "effect";

import type { ClientId, TenantId, UserId } from "../../foundation/ids.ts";
import type { IdempotencyStore } from "../idempotency/idempotency.ts";
import type { Payment, Price } from "../payments/payments.ts";
import {
  bind,
  type Implemented,
  type Ready,
  type Runs,
  start,
  type Unpaid,
} from "./internal/bind.ts";
import { declare, type OnlyKnown } from "./internal/declare.ts";
import type { Refused } from "./internal/refused.ts";

export type Role = "owner" | "admin" | "member";

// Who may run an action: anyone, with no account; anyone signed in; or these roles in a tenant.
export type Allowed = "anyone" | "signed-in" | ReadonlyArray<Role>;

// How a call came in: a person in the app, or an agent. A command line is an HTTP client.
export type Door = "http" | "mcp";

// Software that acts for a person, as its verified token says.
export interface Agent {
  // Null when the token names no client. Such a caller runs nothing behind sign-in.
  readonly clientId: ClientId | null;
  // What the scopes of the token allow. "write" includes "read".
  readonly may: "nothing" | "read" | "write";
}

export interface User {
  readonly userId: UserId;
  // Null is a person in a browser session. A token never gives null, whoever owns it.
  readonly agent: Agent | null;
}

export interface Membership {
  readonly tenantId: TenantId;
  readonly role: Role;
}

// Who calls, as far as the door knows. Null means nobody signed in, or no place in the tenant.
export interface Caller {
  readonly door: Door;
  readonly user: User | null;
  readonly membership: Membership | null;
}

// What a door hands to the gate.
export interface Call {
  readonly caller: Caller;
  // True when the door knows that the call changes nothing. Over HTTP, that is a GET or a HEAD.
  readonly readOnly: boolean;
  // For a day, a retry with the same key gets the first answer. A refusal frees the key. After any
  // other failure the action may have written, so the key stays in use for 30 seconds.
  readonly idempotencyKey: string | null;
  // Asked only for a public action that costs money, and not of a caller with a token.
  readonly passesBotCheck: Effect.Effect<boolean>;
  // How the caller pays for an action with a price, as the door read it. Null when the caller did not
  // say, which opens Checkout too.
  readonly payment: Payment | null;
  // Unix milliseconds. The action stops then, and an answer after it counts as none.
  readonly deadline: number;
}

export interface Action {
  // verb_noun, such as rename_tenant.
  readonly name: string;
  // One plain sentence for a reader who does not know the code.
  readonly does: string;
  readonly allowed: Allowed;
  // Set when only a person in a browser may do this. Software is refused.
  readonly confirm?: true;
  // Set when doing it twice is harmful. Every call then needs an idempotency key.
  // The gate forgets a key after a day, or 30 seconds after a run that broke, and then runs the action
  // again. So its store saves the key under a unique index, on a row of the same step as the change.
  // When the key is there, the store writes nothing. It gives the result of the first run, or refuses
  // with idempotency-key-reused if the input differs. Call another service only after that step, from
  // the saved row and with a key saved in it. Before a second try, ask that service what the first did.
  readonly once?: true;
  // Set when each run costs money. A public call then passes the check against bots, if it is on.
  readonly costs?: true;
  // Set when it must be paid for. The gate asks for the money, on every door. Such an action is public,
  // `once` and `costs`, has the output `Sold`, and has no run function.
  readonly price?: Price;
  // A struct with named fields, where every text and list has a maximum.
  readonly input: Schema.ConstraintDecoder<object>;
  // Only the fields named here reach the caller. Use Schema.Null when there is nothing to say.
  readonly output: Schema.ConstraintCodec<unknown, unknown>;
  // The reasons this action itself can say no. The gate adds its own.
  readonly refuses: ReadonlyArray<string>;
  // The audit event that the change writes.
  readonly records?: string;
}

// The input of an action that needs none. Schema.Struct({}) would accept any value.
export const noInput = Schema.Record(Schema.String, Schema.Never);

// Every reason the gate can say no, before the action runs.
export type GateCode =
  // Nobody is signed in, and the action needs it.
  | "unauthenticated"
  // The token of this software names no client, so no record could say what it did.
  | "client-required"
  // The scopes of the token do not cover this call. `needs` of the refusal says which one does.
  | "insufficient-scope"
  // The caller has no place in this tenant, which looks the same as a tenant that does not exist.
  | "not-found"
  // The input has a wrong, missing or unknown field.
  | "invalid-input"
  // The caller's role is not on the action's list.
  | "forbidden"
  // Only a person in a signed-in browser may do this, and the caller is software.
  | "needs-confirmation"
  | "bot-check-failed"
  // It has a price, and Stripe does not say that it is paid. The error PaymentRequired says where to pay.
  | "payment-required"
  // The key is missing or malformed. For a public action, the client must make it with
  // crypto.randomUUID(): whoever has the key gets the answer.
  | "idempotency-key-required"
  // The first call with this key still runs.
  | "idempotency-key-in-use"
  // The key was used for another action, tenant or input.
  | "idempotency-key-reused";

// The gate's own codes that this action can answer with, in the order above. A door that takes no
// idempotency key, such as a GET, says so, and gets none of the codes about it.
export { gateCodesOf } from "./internal/gate.ts";

// Whether a run changes something or costs money, whatever the door says. No GET may run such an action.
export { alwaysWrites } from "./internal/gate.ts";

// The form of an idempotency key: visible ASCII, or a random UUID for a public action.
export { keyPatternOf } from "./internal/once.ts";

// The JSON Schema of an input or an output, as the published contract states it. The fields are at its
// root, also when the schema has a name.
export { type WireSchema, wireSchemaOf } from "./internal/wire-schema.ts";

// One bad field of an invalid input, with a code for what is wrong.
export type { FieldIssue as Issue } from "../../foundation/field-issues.ts";

// A no that the caller may see: a code, and the bad fields when the code is invalid-input.
export { Refused } from "./internal/refused.ts";

// Checks the types of an action, and adds it to the list that docs/system.md is made from.
export const action = <const A extends Action>(declared: A & OnlyKnown<A>): A => declare(declared);

// Every action declared so far. The system map compares it with what the features list.
export { declaredActions } from "./internal/declare.ts";

// Whether an input field takes a PublicId, which a door must keep out of anything that is logged.
export { holdsPublicId } from "./internal/output-rules.ts";

// An action with its run function, ready for a door.
export type { Ready } from "./internal/bind.ts";

// Joins the actions of a feature to the functions that run them. It does not compile when one is
// missing, returns the wrong output or refuses with an undeclared code. An action with a price has none.
export const implement = <As extends Readonly<Record<string, Action>>, Rs extends Runs<As>>(
  actions: As,
  runs: Rs,
): Implemented<As, Rs> => bind(actions, runs);

// Runs an action, and is the only way to. It checks who calls, what their software may do, the input,
// the role, then that a person decided, and then that it is paid for. The answer is in its JSON form.
export const execute = <A extends Action, R>(
  ready: Ready<A, R>,
  call: Call,
  input: Schema.Json,
): Effect.Effect<
  A["output"]["Encoded"],
  Refused<A["refuses"][number] | GateCode> | Unpaid<A>,
  R | IdempotencyStore
> => start(ready, call, input);
