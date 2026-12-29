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

export type Allowed = "anyone" | "signed-in" | ReadonlyArray<Role>;

export type Door = "http" | "mcp";

// Software that acts for a person, as its verified token says.
export interface Agent {
  // Null when the token names no client. Such a caller runs nothing behind sign-in.
  readonly clientId: ClientId | null;
  // "write" includes "read".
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

// Null means nobody signed in, or no place in the tenant.
export interface Caller {
  readonly door: Door;
  readonly user: User | null;
  readonly membership: Membership | null;
}

export interface Call {
  readonly caller: Caller;
  // Over HTTP, that is a GET or a HEAD.
  readonly readOnly: boolean;
  // For a day, a retry with the same key gets the first answer. A refusal frees the key. After any
  // other failure the action may have written, so the key stays in use for 30 seconds.
  readonly idempotencyKey: string | null;
  // Asked only for a public action that costs money, and not of a caller with a token.
  readonly passesBotCheck: Effect.Effect<boolean>;
  // Null when the caller did not say, which opens Checkout too.
  readonly payment: Payment | null;
  // Unix milliseconds. An answer after it counts as none.
  readonly deadline: number;
}

export interface Action {
  // verb_noun, such as rename_tenant.
  readonly name: string;
  // One plain sentence for a reader who does not know the code.
  readonly does: string;
  readonly allowed: Allowed;
  // Only a person in a browser may do this. Software is refused.
  readonly confirm?: true;
  // Doing it twice is harmful, so every call needs an idempotency key. The gate can forget a key
  // and run the action again. So the store saves the key under a unique index, in the same step as
  // the change, and writes nothing when it is there. Call another service only after that step,
  // from the saved row and with a key saved in it. Before a second try, ask that service what the
  // first did.
  readonly once?: true;
  // Each run costs money. A public call then passes the check against bots, if it is on.
  readonly costs?: true;
  // The gate asks for the money, on every door. Such an action is public, `once` and `costs`, has
  // the output `Sold`, and has no run function.
  readonly price?: Price;
  // Every text and list has a maximum.
  readonly input: Schema.ConstraintDecoder<object>;
  // Only the fields named here reach the caller. Use Schema.Null when there is nothing to say.
  readonly output: Schema.ConstraintCodec<unknown, unknown>;
  // The gate adds its own.
  readonly refuses: ReadonlyArray<string>;
  // The audit event that the change writes.
  readonly records?: string;
}

// Schema.Struct({}) would accept any value.
export const noInput = Schema.Record(Schema.String, Schema.Never);

export type GateCode =
  | "unauthenticated"
  // The token of this software names no client, so no record could say what it did.
  | "client-required"
  // `needs` of the refusal says which scope does.
  | "insufficient-scope"
  // The same as for a tenant that does not exist.
  | "not-found"
  | "invalid-input"
  | "forbidden"
  | "needs-confirmation"
  | "bot-check-failed"
  // The error PaymentRequired says where to pay.
  | "payment-required"
  // For a public action, the client must make the key with crypto.randomUUID(): whoever has it gets
  // the answer.
  | "idempotency-key-required"
  // The first call with this key still runs.
  | "idempotency-key-in-use"
  // The key was used for another action, tenant or input.
  | "idempotency-key-reused";

// In the order above. A door that takes no idempotency key gets none of the codes about it.
export { gateCodesOf } from "./internal/gate.ts";

// No GET may run such an action, whatever the door says.
export { alwaysWrites } from "./internal/gate.ts";

export { keyPatternOf } from "./internal/once.ts";

// The fields are at its root, also when the schema has a name.
export { type WireSchema, wireSchemaOf } from "./internal/wire-schema.ts";

export type { FieldIssue as Issue } from "../../foundation/field-issues.ts";

// A no that the caller may see.
export { Refused } from "./internal/refused.ts";

// Adds the action to the list that docs/system.md is made from.
export const action = <const A extends Action>(declared: A & OnlyKnown<A>): A => declare(declared);

export { declaredActions } from "./internal/declare.ts";

// A door must keep a PublicId out of anything that is logged.
export { holdsPublicId } from "./internal/output-rules.ts";

export type { Ready } from "./internal/bind.ts";

// It does not compile when a function is missing, returns the wrong output or refuses with an
// undeclared code. An action with a price has none.
export const implement = <As extends Readonly<Record<string, Action>>, Rs extends Runs<As>>(
  actions: As,
  runs: Rs,
): Implemented<As, Rs> => bind(actions, runs);

// The only way to run an action. It checks who calls, what their software may do, the input, the
// role, that a person decided, and that it is paid for.
export const execute = <A extends Action, R>(
  ready: Ready<A, R>,
  call: Call,
  input: Schema.Json,
): Effect.Effect<
  A["output"]["Encoded"],
  Refused<A["refuses"][number] | GateCode> | Unpaid<A>,
  R | IdempotencyStore
> => start(ready, call, input);
