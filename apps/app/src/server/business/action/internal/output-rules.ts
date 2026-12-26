import type { Schema } from "effect";
import { SchemaAST as AST } from "effect";

import { PublicId } from "../../../foundation/ids.ts";
import { isValue } from "./marks.ts";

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

// Every value in a schema, at each path, in each form from the decoded one to the one on the wire.
// A schema that contains itself ends where it starts again.
const placesIn = (place: Place, above: ReadonlySet<AST.AST> = new Set()): ReadonlyArray<Place> => {
  if (above.has(place.ast)) {
    return [];
  }

  const next = [
    ...inside(place),
    ...(place.ast.encoding ?? []).map(({ to }) => ({ path: place.path, ast: to })),
  ];

  const around = new Set([...above, place.ast]);

  return [place, ...next.flatMap((found) => placesIn(found, around))];
};

// Has a fixed set of names, because encoding keeps whatever an open struct lets in.
const isClosed = (ast: AST.Objects): boolean =>
  ast.propertySignatures.length > 0 && ast.indexSignatures.length === 0;

// One value, or something whose parts are places of their own.
const isKnown = ({ path, ast }: Place): boolean =>
  [
    AST.isString,
    AST.isNumber,
    AST.isBoolean,
    AST.isBigInt,
    AST.isLiteral,
    AST.isTemplateLiteral,
    AST.isNull,
    AST.isArrays,
    AST.isUnion,
    AST.isSuspend,
  ].some((is) => is(ast)) ||
  (AST.isUndefined(ast) && path !== "output") ||
  (AST.isObjects(ast) && isClosed(ast)) ||
  (AST.isDeclaration(ast) && (ast.encoding !== undefined || isValue(ast.annotations)));

// Accepts what it knows and refuses the rest, so a new kind of schema never slips through.
export const outputProblems = ({ ast }: Schema.Constraint): ReadonlyArray<string> => [
  ...new Set(
    placesIn({ path: "output", ast }).flatMap((place) =>
      isKnown(place)
        ? []
        : [
            `${place.path} must name each of its fields. For an action with no answer, use Schema.Null.`,
          ],
    ),
  ),
];

const isPublicId = ({ checks }: AST.AST): boolean =>
  PublicId.ast.checks?.every((check) => checks?.includes(check) === true) === true;

const isGuessable = (ast: AST.AST): boolean =>
  [AST.isString, AST.isNumber, AST.isBigInt, AST.isTemplateLiteral].some((is) => is(ast)) &&
  !isPublicId(ast);

const isId = (path: string): boolean => /(?:\.id|Id)(?:\[\])*$/u.test(path);

// With no account to check, the ID itself decides who may read.
export const publicIdProblems = (
  side: string,
  { ast }: Schema.Constraint,
): ReadonlyArray<string> => [
  ...new Set(
    placesIn({ path: side, ast }).flatMap(({ path, ast: held }) =>
      isId(path) && isGuessable(held)
        ? [`${path} must be a PublicId, because anyone can call this action.`]
        : [],
    ),
  ),
];
