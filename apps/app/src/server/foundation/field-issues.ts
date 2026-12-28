// Says what is wrong with each field of an input, as a code that the client turns into text.
import { Match, Option, Schema, SchemaAST, type SchemaIssue } from "effect";

interface Plain {
  field: string;
  code: "required" | "unexpected" | "invalid";
}

interface BelowMinimum {
  field: string;
  code: "too-short" | "too-few" | "too-small";
  params: { min: number };
}

interface AboveMaximum {
  field: string;
  code: "too-long" | "too-many" | "too-large";
  params: { max: number };
}

interface OutOfRange {
  field: string;
  code: "out-of-range";
  params: { min: number; max: number };
}

export type FieldIssue = Plain | BelowMinimum | AboveMaximum | OutOfRange;

// The checks whose limit a person can use. A limit that is itself not allowed is not here,
// because "0 or more" would be wrong for it.
const Limit = Schema.Union([
  Schema.Struct({
    id: Schema.Literal("effect/schema/isMinLength"),
    payload: Schema.Struct({ minLength: Schema.Finite }),
  }),
  Schema.Struct({
    id: Schema.Literal("effect/schema/isMaxLength"),
    payload: Schema.Struct({ maxLength: Schema.Finite }),
  }),
  Schema.Struct({
    id: Schema.Literal("effect/schema/isMaxCodePoints"),
    payload: Schema.Struct({ maxCodePoints: Schema.Finite }),
  }),
  Schema.Struct({
    id: Schema.Literal("effect/schema/isGreaterThanOrEqualTo"),
    payload: Schema.Struct({ minimum: Schema.Finite }),
  }),
  Schema.Struct({
    id: Schema.Literal("effect/schema/isLessThanOrEqualTo"),
    payload: Schema.Struct({ maximum: Schema.Finite }),
  }),
  Schema.Struct({
    id: Schema.Literal("effect/schema/isBetween"),
    payload: Schema.Struct({ minimum: Schema.Finite, maximum: Schema.Finite }),
  }),
]);

const readLimit = Schema.decodeUnknownOption(Limit, { onExcessProperty: "error" });

interface Place {
  readonly field: string;
  // The length of a list counts items, and the length of a text counts characters.
  readonly isList: boolean;
}

const limitIssue = ({ field, isList }: Place, limit: typeof Limit.Type): FieldIssue => {
  switch (limit.id) {
    case "effect/schema/isMinLength":
      return {
        field,
        code: isList ? "too-few" : "too-short",
        params: { min: limit.payload.minLength },
      };
    case "effect/schema/isMaxLength":
      return {
        field,
        code: isList ? "too-many" : "too-long",
        params: { max: limit.payload.maxLength },
      };
    case "effect/schema/isMaxCodePoints":
      return { field, code: "too-long", params: { max: limit.payload.maxCodePoints } };
    case "effect/schema/isGreaterThanOrEqualTo":
      return { field, code: "too-small", params: { min: limit.payload.minimum } };
    case "effect/schema/isLessThanOrEqualTo":
      return { field, code: "too-large", params: { max: limit.payload.maximum } };
    default:
      return {
        field,
        code: "out-of-range",
        params: { min: limit.payload.minimum, max: limit.payload.maximum },
      };
  }
};

const issuesAt = (place: Place, issue: SchemaIssue.Issue): ReadonlyArray<FieldIssue> => {
  const { field } = place;

  return Match.value(issue).pipe(
    Match.tags({
      Pointer: ({ path, issue: inner }) =>
        issuesAt(
          { field: [field, ...path.map(String)].filter(Boolean).join("."), isList: false },
          inner,
        ),
      Encoding: ({ issue: inner }) => issuesAt(place, inner),
      Composite: ({ ast, issues }) =>
        issues.flatMap((inner) => issuesAt({ field, isList: SchemaAST.isArrays(ast) }, inner)),
      Filter: ({ filter, issue: inner }) =>
        Option.match(readLimit(filter.annotations?.["representation"]), {
          onSome: (limit) => [limitIssue(place, limit)],
          onNone: () => issuesAt(place, inner),
        }),
      InvalidType: ({ ast }) => [
        { field, code: SchemaAST.isNever(ast) ? ("unexpected" as const) : ("invalid" as const) },
      ],
      MissingKey: () => [{ field, code: "required" as const }],
      UnexpectedKey: () => [{ field, code: "unexpected" as const }],
    }),
    Match.orElse(() => [{ field, code: "invalid" as const }]),
  );
};

export const fieldIssues = (issue: SchemaIssue.Issue): ReadonlyArray<FieldIssue> =>
  issuesAt({ field: "", isList: false }, issue);
