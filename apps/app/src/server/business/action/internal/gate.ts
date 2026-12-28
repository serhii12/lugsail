import { Effect, Predicate, Schema, Struct } from "effect";

import { fieldIssues } from "../../../foundation/field-issues.ts";
import type { Action, Allowed, Call, Caller, GateCode, Membership, User } from "../action.ts";
import { Refused } from "./refused.ts";
import { STRICT } from "./wire-schema.ts";

type Anyone = Pick<Caller, "door">;

type SignedIn = Anyone & { readonly user: User };

type Member = SignedIn & { readonly membership: Membership };

// What a run function learns about its caller: what `allowed` proves, and nothing that is null.
export type CallerFor<A extends Allowed> = A extends "anyone"
  ? Anyone
  : A extends "signed-in"
    ? SignedIn
    : Member;

const deny = (code: GateCode) => Effect.fail(new Refused(code, { denied: true }));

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
  door === "http" && user !== null && user.agent === null;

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
    ? Effect.fail(new Refused("invalid-input", { issues: [{ field: "", code: "invalid" }] }))
    : Schema.decodeUnknownEffect(
        schema,
        STRICT,
      )(input).pipe(
        Effect.mapError(
          (error) => new Refused("invalid-input", { issues: fieldIssues(error.issue) }),
        ),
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
  { caller, passesBotCheck }: Call,
): Effect.Effect<void, Refused<GateCode>> =>
  allowed === "anyone" && costs === true && (caller.user?.agent ?? null) === null
    ? Effect.flatMap(passesBotCheck, (passed) => (passed ? Effect.void : deny("bot-check-failed")))
    : Effect.void;

// When the gate can answer with each code. The key codes come with every action whose door takes a key.
const COMES_WITH: Readonly<Record<GateCode, (action: Action, takesKey: boolean) => boolean>> = {
  unauthenticated: ({ allowed }) => allowed !== "anyone",
  "not-found": ({ allowed }) => !Predicate.isString(allowed),
  "invalid-input": () => true,
  forbidden: ({ allowed }) => !Predicate.isString(allowed),
  "needs-confirmation": ({ confirm }) => confirm === true,
  "bot-check-failed": ({ allowed, costs }) => allowed === "anyone" && costs === true,
  "payment-required": ({ price }) => price !== undefined,
  "idempotency-key-required": (_action, takesKey) => takesKey,
  "idempotency-key-in-use": (_action, takesKey) => takesKey,
  "idempotency-key-reused": (_action, takesKey) => takesKey,
};

export const gateCodesOf = (action: Action, takesKey = true): ReadonlyArray<GateCode> =>
  Struct.keys(COMES_WITH).filter((code) => COMES_WITH[code](action, takesKey));
