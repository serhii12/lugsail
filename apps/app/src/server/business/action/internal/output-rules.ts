import type { Schema } from "effect";
import { SchemaAST as AST } from "effect";

import { PublicId } from "../../../foundation/ids.ts";

interface Place {
  readonly path: string;
  readonly ast: AST.AST;
}

const inside = ({ path, ast }: Place): ReadonlyArray<Place> => {
  if (AST.isObjects(ast)) {
    return [
      ...ast.propertySignatures.map(({ name, type }) => ({
        path: `${path}.${String(name)}`,
        ast: type,
      })),
      ...ast.indexSignatures.map(({ type }) => ({ path: `${path}.*`, ast: type })),
    ];
  }

  if (AST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest].map((item) => ({ path: `${path}[]`, ast: item }));
  }

  if (AST.isUnion(ast)) {
    return ast.types.map((part) => ({ path, ast: part }));
  }

  if (AST.isSuspend(ast)) {
    return [{ path, ast: ast.thunk() }];
  }

  return AST.isDeclaration(ast) ? ast.typeParameters.map((held) => ({ path, ast: held })) : [];
};

// Every value in a schema, in each form from the decoded one to the one on the wire.
const placesIn = (path: string, schema: Schema.Constraint): ReadonlyArray<Place> => {
  const seen = new Set<AST.AST>();
  const found: Array<Place> = [];
  const next: Array<Place> = [{ path, ast: schema.ast }];

  for (let place = next.pop(); place !== undefined; place = next.pop()) {
    if (!seen.has(place.ast)) {
      seen.add(place.ast);
      found.push(place);
      next.push(
        ...inside(place),
        ...(place.ast.encoding ?? []).map(({ to }) => ({ path: place?.path ?? path, ast: to })),
      );
    }
  }

  return found;
};

const isEmptyStruct = (ast: AST.AST): boolean =>
  AST.isObjects(ast) && ast.propertySignatures.length + ast.indexSignatures.length === 0;

const holdsAnything = (ast: AST.AST): boolean =>
  isEmptyStruct(ast) || [AST.isUnknown, AST.isAny, AST.isObjectKeyword].some((is) => is(ast));

// JSON has no text for it, so there would be nothing to save under an idempotency key.
const isNothing = (ast: AST.AST): boolean => AST.isVoid(ast) || AST.isUndefined(ast);

// Encoding drops what the schema does not name, and an open schema names nothing.
export const outputProblems = (output: Schema.Constraint): ReadonlyArray<string> =>
  placesIn("output", output).flatMap(({ path, ast }) =>
    holdsAnything(ast) || (path === "output" && isNothing(ast))
      ? [`${path} must name each of its fields. For an action with no answer, use Schema.Null.`]
      : [],
  );

const isPublicId = ({ checks }: AST.AST): boolean =>
  PublicId.ast.checks?.every((check) => checks?.includes(check) === true) === true;

const isGuessable = (ast: AST.AST): boolean =>
  [AST.isString, AST.isNumber, AST.isBigInt, AST.isTemplateLiteral].some((is) => is(ast)) &&
  !isPublicId(ast);

const isId = (path: string): boolean => /(?:\.id|Id)(?:\[\])*$/u.test(path);

// With no account to check, the ID itself decides who may read.
export const publicIdProblems = (
  side: string,
  schema: Schema.Constraint,
): ReadonlyArray<string> => [
  ...new Set(
    placesIn(side, schema).flatMap(({ path, ast }) =>
      isId(path) && isGuessable(ast)
        ? [`${path} must be a PublicId, because anyone can call this action.`]
        : [],
    ),
  ),
];
