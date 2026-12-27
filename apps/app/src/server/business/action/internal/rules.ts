import { Result, Schema, SchemaAST as AST } from "effect";

import type { Action } from "../action.ts";
import { declaredActions } from "./declare.ts";
import { hasCheck, isFinite, isValue, marked } from "./marks.ts";
import { outputProblems, publicIdProblems } from "./output-rules.ts";
import { priceProblems } from "./price-rules.ts";

const NAME = /^[a-z]+(?:_[a-z0-9]+)+$/u;
const SENTENCE = /^(?=.{1,200}$)(?!.*[.!?]\s).*[^\s.!?]\.$/u;

// A hint for the author, not a guard: a secret under any other name passes.
const SECRET =
  /pass(?:word|wd|phrase)|secret|token|jwt|bearer|cookie|authorization|credential|session ?id|\b(?:otp|pin|cvv)\b|(?<!^|^idempotency )key$/u;

const hasMaximum = hasCheck(marked("isMaxLength", "isBetweenLength", "isUUID"));

// From the decoded type to what arrives on the wire, which is last.
const stagesOf = (ast: AST.AST): ReadonlyArray<AST.AST> => [
  ast,
  ...(ast.encoding ?? []).flatMap(({ to }) => stagesOf(to)),
];

const isScalar = (ast: AST.AST): boolean =>
  [AST.isBoolean, AST.isLiteral, AST.isNull, AST.isUndefined, AST.isString].some((is) => is(ast)) ||
  (AST.isNumber(ast) && isFinite(ast));

// One value, with no fields or items inside it.
const isFlat = (ast: AST.AST): boolean =>
  stagesOf(ast).every(
    (stage) =>
      isScalar(stage) ||
      (AST.isUnion(stage) && stage.types.every(isFlat)) ||
      (AST.isDeclaration(stage) &&
        isValue(stage.annotations) &&
        stage.typeParameters.every(isFlat)),
  );

const isSecret = (name: string): boolean =>
  SECRET.test(name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/gu, " ").toLowerCase());

const structProblems = (path: string, struct: AST.Objects): ReadonlyArray<string> => {
  const { propertySignatures: fields, indexSignatures: open } = struct;

  if (open.some(({ type }) => !AST.isNever(type)) || fields.length + open.length === 0) {
    return [`${path} must name each of its fields. For an action without input, use noInput.`];
  }

  return fields.flatMap(({ name, type }) => {
    const field = `${path}.${String(name)}`;
    const secret = isSecret(String(name)) ? [`${field} looks like a secret. Remove it.`] : [];

    return secret.concat(problemsAt(field, type));
  });
};

const listProblems = (path: string, list: AST.Arrays): ReadonlyArray<string> => {
  const items = new Set([...list.elements, ...list.rest]);

  return list.rest.length === 1 && items.size === 1 && hasMaximum(list)
    ? list.rest.flatMap((item) => problemsAt(`${path}[]`, item))
    : [`${path} must be Schema.Array with Schema.isMaxLength. Tuples are not accepted.`];
};

// Accepts what it knows and refuses the rest, so a new kind of schema never slips through.
const stageProblems = (path: string, stage: AST.AST): ReadonlyArray<string> => {
  if (AST.isObjects(stage)) {
    return structProblems(path, stage);
  }

  if (AST.isArrays(stage)) {
    return listProblems(path, stage);
  }

  if (AST.isUnion(stage)) {
    return stage.types.flatMap((part) => problemsAt(path, part));
  }

  if (AST.isString(stage) && !hasMaximum(stage)) {
    return [`${path} needs Schema.isMaxLength on the text that arrives, before any transform.`];
  }

  return isScalar(stage)
    ? []
    : [`${path} has a type that no input may have. Use Schema.Finite or Int for a number.`];
};

// A class or an Option. The stage after it says what it holds.
const isHolder = (ast: AST.AST): boolean => AST.isDeclaration(ast) && ast.typeParameters.length > 0;

function problemsAt(path: string, ast: AST.AST): ReadonlyArray<string> {
  const stages = stagesOf(ast);

  if (stages.some(isFlat) && !stages.every(isFlat)) {
    return [`${path} may turn text only into a finite number, a date, a decimal or a literal.`];
  }

  return stages
    .filter((stage) => stage === stages.at(-1) || !(isFlat(stage) || isHolder(stage)))
    .flatMap((stage) => stageProblems(path, stage));
}

const inputProblems = ({ ast }: Action["input"]): Iterable<string> =>
  stagesOf(ast).slice(-1).some(AST.isObjects)
    ? new Set(problemsAt("input", ast))
    : ["input must be a struct. For an action without input, use noInput."];

const jsonProblems = (side: string, schema: Schema.Constraint): ReadonlyArray<string> =>
  Result.match(
    Result.try(() => Schema.toJsonSchemaDocument(schema)),
    { onSuccess: () => [], onFailure: (error) => [`${side} has no JSON Schema. ${String(error)}`] },
  );

// The limit of an action name in Cloudflare Turnstile, which ties a token to one action.
const MAX_BOT_CHECK_NAME = 32;

const publicProblems = ({
  name,
  allowed,
  confirm,
  costs,
  input,
  output,
}: Action): ReadonlyArray<string> =>
  allowed === "anyone"
    ? [
        ...(confirm === true ? ["confirm needs someone signed in, so nobody could run this."] : []),
        ...(costs === true && name.length > MAX_BOT_CHECK_NAME
          ? [
              `a public action that costs money needs a name of at most ${MAX_BOT_CHECK_NAME} characters.`,
            ]
          : []),
        ...publicIdProblems("input", input),
        ...publicIdProblems("output", output),
      ]
    : [];

// Cloudflare cuts the name of a span there. One character is one byte, because NAME allows only ASCII.
const MAX_SPAN_NAME = 64;

const problemsOf = (action: Action): ReadonlyArray<string> => [
  ...(declaredActions().has(action) ? [] : ["declare it with action()."]),
  ...(NAME.test(action.name) ? [] : ["name must be verb_noun, such as rename_tenant."]),
  ...(action.name.length > MAX_SPAN_NAME ? [`name must be at most ${MAX_SPAN_NAME} bytes.`] : []),
  ...(SENTENCE.test(action.does) ? [] : ["does must be one sentence, at most 200 characters."]),
  ...inputProblems(action.input),
  ...outputProblems(action.output),
  ...publicProblems(action),
  ...priceProblems(action),
  ...(["input", "output"] as const).flatMap((side) => jsonProblems(side, action[side])),
];

export const checkRules = (actions: ReadonlyArray<Action>): void => {
  const problems = actions.flatMap((action) =>
    problemsOf(action).map((problem) => `${action.name}: ${problem}`),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
};
