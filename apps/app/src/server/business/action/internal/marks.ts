import type { SchemaAST as AST } from "effect";
import { Schema } from "effect";

// Finds the kinds of Effect's own schemas and checks, by the ID that Effect gives each.
export const marked = (...names: ReadonlyArray<string>) => {
  const id = Schema.Literals(names.map((name) => `effect/schema/${name}`));

  return Schema.is(Schema.Struct({ representation: Schema.Struct({ id }) }));
};

export const hasCheck = (isWanted: ReturnType<typeof marked>) => {
  const isIn = (check: AST.Check<never>): boolean =>
    "checks" in check ? check.checks.some(isIn) : isWanted(check.annotations);

  return ({ checks }: AST.AST): boolean => checks?.some(isIn) === true;
};

export const isFinite = hasCheck(marked("isFinite", "isInt"));

export const isValue = marked("Date", "DateTimeUtc", "BigDecimal", "Option");
