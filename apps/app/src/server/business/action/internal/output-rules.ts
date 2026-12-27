import { Predicate, Schema, SchemaAST as AST } from "effect";

import { PublicId } from "../../../foundation/ids.ts";
import type { Action } from "../action.ts";
import { isFinite, isValue } from "./marks.ts";

interface Place {
  readonly path: string;
  readonly ast: AST.AST;
  // A field that may be left out.
  readonly optional: boolean;
}

const isId = (path: string): boolean => /(?:\.id|Id)(?:\[\])*$/u.test(path);

const rootOf = (path: string, { ast }: Schema.Constraint): Place => ({
  path,
  ast,
  optional: false,
});

const inside = ({ path, ast, optional }: Place): ReadonlyArray<Place> => {
  if (AST.isObjects(ast)) {
    return [
      ...ast.propertySignatures.map(({ name, type }) => ({
        path: `${path}.${String(name)}`,
        ast: type,
        optional: AST.isOptional(type),
      })),
      ...ast.indexSignatures.map(({ type }) => ({
        path: `${path}.*`,
        ast: type,
        optional: false,
      })),
    ];
  }

  if (AST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest].map((item) => ({
      path: `${path}[]`,
      ast: item,
      optional: false,
    }));
  }

  if (AST.isUnion(ast)) {
    return ast.types.map((part) => ({ path, ast: part, optional }));
  }

  if (AST.isSuspend(ast)) {
    return [{ path, ast: ast.thunk(), optional }];
  }

  return AST.isDeclaration(ast)
    ? ast.typeParameters.map((held) => ({ path, ast: held, optional }))
    : [];
};

// Every value in a schema, at each path, in each form from the decoded one to the one on the wire.
// A schema that contains itself ends where it starts again, unless other rules apply there.
const placesIn = (place: Place, above: ReadonlyArray<Place> = []): ReadonlyArray<Place> => {
  const isRepeated = above.some(
    ({ path, ast, optional }) =>
      ast === place.ast && optional === place.optional && isId(path) === isId(place.path),
  );

  if (isRepeated) {
    return [];
  }

  const next = [
    ...inside(place),
    ...(place.ast.encoding ?? []).map(({ to }) => ({
      path: place.path,
      ast: to,
      optional: place.optional,
    })),
  ];

  return [place, ...next.flatMap((found) => placesIn(found, [...above, place]))];
};

// Has a fixed set of names, because encoding keeps whatever an open struct lets in.
const isClosed = (ast: AST.Objects): boolean =>
  ast.propertySignatures.length > 0 && ast.indexSignatures.length === 0;

// One value, or something whose parts are places of their own.
const isKnown = ({ ast }: Place): boolean =>
  [
    AST.isString,
    AST.isNumber,
    AST.isBoolean,
    AST.isBigInt,
    AST.isLiteral,
    AST.isTemplateLiteral,
    AST.isNull,
    AST.isUndefined,
    AST.isArrays,
    AST.isUnion,
    AST.isSuspend,
  ].some((is) => is(ast)) ||
  (AST.isObjects(ast) && isClosed(ast)) ||
  (AST.isDeclaration(ast) && (ast.encoding !== undefined || isValue(ast.annotations)));

// JSON cannot carry a NaN, a big number or an undefined value: it changes or drops them, or fails after
// the action ran. Only a field that may be left out can be undefined.
const isJson = ({ ast, optional }: Place): boolean =>
  [
    AST.isString,
    AST.isTemplateLiteral,
    AST.isBoolean,
    AST.isNull,
    AST.isArrays,
    AST.isObjects,
    AST.isUnion,
    AST.isSuspend,
  ].some((is) => is(ast)) ||
  (AST.isNumber(ast) && isFinite(ast)) ||
  (AST.isLiteral(ast) && !Predicate.isBigInt(ast.literal)) ||
  (AST.isUndefined(ast) && optional);

// Accepts what it knows and refuses the rest, so a new kind of schema never slips through.
export const outputProblems = (output: Schema.Constraint): ReadonlyArray<string> => {
  const open = placesIn(rootOf("output", output))
    .filter((place) => !isKnown(place))
    .map(
      ({ path }) =>
        `${path} must name each of its fields. For an action with no answer, use Schema.Null.`,
    );

  const strange = placesIn(rootOf("output", Schema.toEncoded(output)))
    .filter((place) => !isJson(place))
    .map(
      ({ path }) =>
        `${path} must reach the caller as plain JSON. Use Schema.Finite or Int for a number, and a schema that makes text for a date, such as Schema.DateFromString.`,
    );

  return [...new Set([...open, ...strange])];
};

// The JSON Schema of an undefined value is null, and the gate refuses null there.
export const nullableProblems = (input: Schema.Constraint): ReadonlyArray<string> =>
  placesIn(rootOf("input", Schema.toEncoded(input)))
    .filter(({ ast }) => AST.isUndefined(ast))
    .map(
      ({ path }) =>
        `${path} may be undefined, which JSON cannot say. Use Schema.optionalKey, or the form of a default or an Option that ends in Key.`,
    );

const isPublicId = ({ checks }: AST.AST): boolean =>
  PublicId.ast.checks?.every((check) => checks?.includes(check) === true) === true;

// One of its checks is enough: a description or a second brand replaces the last one.
export const holdsPublicId = ({ input }: Pick<Action, "input">, field: string): boolean =>
  placesIn(rootOf("input", input)).some(
    ({ path, ast }) =>
      path === `input.${field}` &&
      PublicId.ast.checks?.some((check) => ast.checks?.includes(check) === true) === true,
  );

// A list, a union and a recursion are looked at through their parts.
const isUnguessable = (ast: AST.AST): boolean =>
  isPublicId(ast) || [AST.isNull, AST.isArrays, AST.isUnion, AST.isSuspend].some((is) => is(ast));

// With no account to check, the ID itself decides who may read.
export const publicIdProblems = (
  side: string,
  schema: Schema.Constraint,
): ReadonlyArray<string> => [
  ...new Set(
    placesIn(rootOf(side, schema)).flatMap(({ path, ast: held }) =>
      isId(path) && !isUnguessable(held)
        ? [`${path} must be a PublicId or null, because anyone can call this action.`]
        : [],
    ),
  ),
];
