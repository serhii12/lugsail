import { Schema } from "effect";

// Finds the kinds of Effect's own schemas and checks, by the ID that Effect gives each.
export const marked = (...names: ReadonlyArray<string>) => {
  const id = Schema.Literals(names.map((name) => `effect/schema/${name}`));

  return Schema.is(Schema.Struct({ representation: Schema.Struct({ id }) }));
};

export const isValue = marked("Date", "DateTimeUtc", "BigDecimal", "Option");
