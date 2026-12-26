import { Result, Schema, SchemaAST as AST } from "effect";

import type { Action } from "../action.ts";

const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;
const SENTENCE = /^(?=.{1,200}$)(?!.*[.!?]\s).*[^\s.!?]\.$/u;

// A hint for the author, not a guard: a secret under any other name passes.
const SECRET =
  /pass(?:word|wd|phrase)|secret|token|jwt|bearer|cookie|authorization|credential|session ?id|\b(?:otp|pin|cvv)\b|(?<!^|^idempotency )key$/u;

const marked = (...ids: ReadonlyArray<string>) =>
  Schema.is(Schema.Struct({ representation: Schema.Struct({ id: Schema.Literals(ids) }) }));

const isMaxLength = marked("effect/schema/isMaxLength");
const isFinite = marked("effect/schema/isFinite", "effect/schema/isInt");
const isDate = marked("effect/schema/Date", "effect/schema/DateTimeUtc");

const isPlain = (ast: AST.AST): boolean =>
  AST.isBoolean(ast) || AST.isLiteral(ast) || AST.isNull(ast) || AST.isUndefined(ast);

const isScalar = (ast: AST.AST): boolean =>
  [isPlain, AST.isString, AST.isNumber, AST.isBigInt].some((is) => is(ast)) ||
  isDate(ast.annotations);

const hasCheck = (
  isWanted: typeof isMaxLength,
  checks: ReadonlyArray<AST.Check<never>> | undefined,
): boolean =>
  (checks ?? []).some((check) =>
    "checks" in check ? hasCheck(isWanted, check.checks) : isWanted(check.annotations),
  );

// From the decoded type to what arrives on the wire, which is last.
const stagesOf = (ast: AST.AST): ReadonlyArray<AST.AST> => [
  ast,
  ...(ast.encoding ?? []).flatMap(({ to }) => stagesOf(to)),
];

const wireOf = (ast: AST.AST): AST.AST => stagesOf(ast).at(-1) ?? ast;

const stringProblems = (path: string, ast: AST.AST): ReadonlyArray<string> => {
  if (!stagesOf(ast).every(isScalar)) {
    return [`${path} hides data in a string. Make it a struct.`];
  }

  return hasCheck(isMaxLength, wireOf(ast).checks)
    ? []
    : [`${path} needs Schema.isMaxLength on the text that arrives, before any transform.`];
};

const wordsOf = (name: string): string =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/gu, " ").toLowerCase();

const structProblems = (
  path: string,
  { propertySignatures: fields, indexSignatures: open }: AST.Objects,
): ReadonlyArray<string> => {
  if (open.some(({ type }) => !AST.isNever(type)) || fields.length + open.length === 0) {
    return [`${path} must name each of its fields. For an action without input, use noInput.`];
  }

  return fields.flatMap(({ name, type }) => {
    const field = `${path}.${String(name)}`;

    return [
      ...(SECRET.test(wordsOf(String(name))) ? [`${field} looks like a secret. Remove it.`] : []),
      ...problemsAt(field, type),
    ];
  });
};

const listProblems = (
  path: string,
  { elements, rest: [item, ...others], checks }: AST.Arrays,
): ReadonlyArray<string> =>
  item === undefined || elements.length + others.length > 0 || !hasCheck(isMaxLength, checks)
    ? [`${path} must be Schema.Array with Schema.isMaxLength. Tuples are not accepted.`]
    : problemsAt(`${path}[]`, item);

// Accepts what it knows and refuses the rest, so a new kind of schema never slips through.
function problemsAt(path: string, ast: AST.AST): ReadonlyArray<string> {
  const wire = wireOf(ast);

  if (AST.isObjects(wire)) {
    return structProblems(path, wire);
  }

  if (AST.isArrays(wire)) {
    return listProblems(path, wire);
  }

  if (AST.isUnion(wire)) {
    return wire.types.flatMap((part) => problemsAt(path, part));
  }

  if (AST.isString(wire)) {
    return stringProblems(path, ast);
  }

  if (AST.isNumber(wire)) {
    return hasCheck(isFinite, wire.checks) ? [] : [`${path} needs Schema.Finite or Schema.Int.`];
  }

  return isPlain(wire)
    ? []
    : [
        `${path} has a type that no input may have, such as an unknown value, raw JSON or recursion. Use structs, lists, strings, finite numbers, booleans or literals.`,
      ];
}

const inputProblems = ({ ast }: Action["input"]): ReadonlyArray<string> =>
  AST.isObjects(wireOf(ast))
    ? problemsAt("input", ast)
    : ["input must be a struct. For an action without input, use noInput."];

const outputProblems = (output: Action["output"]): ReadonlyArray<string> =>
  Result.match(
    Result.try(() => Schema.toJsonSchemaDocument(output)),
    { onSuccess: () => [], onFailure: (error) => [`output has no JSON Schema. ${String(error)}`] },
  );

const declared = new WeakSet<Action>();

// A type parameter turns off the compiler's check for unknown properties. This puts it back.
export type OnlyKnown<A> = { readonly [K in Exclude<keyof A, keyof Action>]: never };

export const declare = <A extends Action>(action: A): A => {
  declared.add(action);

  return action;
};

const problemsOf = (action: Action): ReadonlyArray<string> => [
  ...(declared.has(action) ? [] : ["declare it with action()."]),
  ...(NAME.test(action.name) ? [] : ["name must be verb_noun, such as rename_tenant."]),
  ...(SENTENCE.test(action.does)
    ? []
    : ["does must be one sentence of at most 200 characters, with a full stop."]),
  ...inputProblems(action.input),
  ...outputProblems(action.output),
];

export const checkRules = (actions: ReadonlyArray<Action>): void => {
  const problems = actions.flatMap((action) =>
    problemsOf(action).map((problem) => `${action.name}: ${problem}`),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
};
