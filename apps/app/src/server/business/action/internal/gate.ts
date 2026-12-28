import { Effect, Predicate, Schema, Struct } from "effect";

import { fieldIssues } from "../../../foundation/field-issues.ts";
import type {
  Action,
  Agent,
  Allowed,
  Call,
  Caller,
  GateCode,
  Membership,
  User,
} from "../action.ts";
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

export const alwaysWrites = ({ records, once, costs, price, confirm }: Action): boolean =>
  [records, once, costs, price, confirm].some((mark) => mark !== undefined);

// A person has no agent, and needs no scope.
const checkAgent = (
  agent: Agent | null,
  needs: "read" | "write",
): Effect.Effect<void, Refused<GateCode>> => {
  if (agent === null) {
    return Effect.void;
  }

  if (agent.clientId === null) {
    return deny("client-required");
  }

  return agent.may === "write" || agent.may === needs
    ? Effect.void
    : Effect.fail(new Refused("insufficient-scope", { denied: true, needs }));
};

// Passes on only what `allowed` needs, so a public action cannot even see that someone signed in. The
// software before the membership, so that a token with no right learns nothing about a tenant.
const identify = (
  action: Action,
  { caller: { door, user, membership }, readOnly }: Call,
): Effect.Effect<CallerFor<Allowed>, Refused<GateCode>> => {
  const { allowed } = action;

  if (allowed === "anyone") {
    return Effect.succeed({ door });
  }

  if (user === null) {
    return deny("unauthenticated");
  }

  const asMember = () =>
    membership === null ? deny("not-found") : Effect.succeed({ door, user, membership });

  return Effect.andThen(
    checkAgent(user.agent, readOnly && !alwaysWrites(action) ? "read" : "write"),
    allowed === "signed-in" ? Effect.succeed({ door, user }) : Effect.suspend(asMember),
  );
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

// The fields whose text has half of a character pair, such as half of an emoji. That is no Unicode text:
// one database fails on it, and another saves what nobody can read again. A field with such a name is
// answered as the one that holds it, so that no answer repeats the name.
const brokenTexts = (value: Schema.Json, field = ""): ReadonlyArray<string> => {
  if (Predicate.isString(value)) {
    return value.isWellFormed() ? [] : [field];
  }

  return Predicate.isObjectKeyword(value)
    ? Object.entries(value).flatMap(([name, inner]) =>
        name.isWellFormed()
          ? brokenTexts(inner, field === "" ? name : `${field}.${name}`)
          : [field],
      )
    : [];
};

const decode = (
  { input: schema }: Action,
  input: Schema.Json,
): Effect.Effect<object, Refused<GateCode>> => {
  // The depth first, because the search for broken texts recurses too.
  const invalid = isTooDeep(input) ? [""] : [...new Set(brokenTexts(input))];

  return invalid.length > 0
    ? Effect.fail(
        new Refused("invalid-input", {
          issues: invalid.map((field) => ({ field, code: "invalid" })),
        }),
      )
    : Schema.decodeUnknownEffect(
        schema,
        STRICT,
      )(input).pipe(
        Effect.mapError(
          (error) => new Refused("invalid-input", { issues: fieldIssues(error.issue) }),
        ),
      );
};

export interface Admitted {
  readonly caller: CallerFor<Allowed>;
  readonly input: object;
}

export const admit = (
  action: Action,
  call: Call,
  input: Schema.Json,
): Effect.Effect<Admitted, Refused<GateCode>> =>
  Effect.gen(function* () {
    // First, so an outsider learns nothing about the tenant or the input.
    const { caller } = call;
    const known = yield* identify(action, call);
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
  "client-required": ({ allowed }) => allowed !== "anyone",
  "insufficient-scope": ({ allowed }) => allowed !== "anyone",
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
