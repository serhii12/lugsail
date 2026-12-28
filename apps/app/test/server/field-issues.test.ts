import { Result, Schema } from "effect";
import { expect, it } from "vite-plus/test";

import { fieldIssues } from "../../src/server/foundation/field-issues.ts";
import { ClientId, PublicId, UserId } from "../../src/server/foundation/ids.ts";

const Text = Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(3));
const List = Schema.Array(Text).check(Schema.isMinLength(1), Schema.isMaxLength(2));

const Num = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(9));

const Input = Schema.Struct({
  short: Text,
  long: Text,
  wide: Schema.String.check(Schema.isMaxCodePoints(2)),
  few: List,
  many: List,
  small: Num,
  large: Num,
  between: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  above: Schema.Finite.check(Schema.isGreaterThan(0)),
  deep: Schema.Struct({ list: List, gone: Text }),
});

it("names every bad field, with the limit that a person can use", () => {
  const { issue } = Result.getOrThrow(
    Result.flip(
      Schema.decodeUnknownResult(Input, { errors: "all", onExcessProperty: "error" })({
        short: "a",
        long: "abcd",
        wide: "🦊🦊🦊",
        few: [],
        many: ["ab", "ab", "ab"],
        small: 0,
        large: 10,
        between: 2,
        above: 0,
        deep: { list: ["abcd"] },
        extra: 1,
      }),
    ),
  );

  expect(fieldIssues(issue).toSorted((a, b) => a.field.localeCompare(b.field))).toEqual([
    // "0 or more" would be wrong.
    { field: "above", code: "invalid" },
    { field: "between", code: "out-of-range", params: { min: 0, max: 1 } },
    { field: "deep.gone", code: "required" },
    { field: "deep.list.0", code: "too-long", params: { max: 3 } },
    { field: "extra", code: "unexpected" },
    { field: "few", code: "too-few", params: { min: 1 } },
    { field: "large", code: "too-large", params: { max: 9 } },
    { field: "long", code: "too-long", params: { max: 3 } },
    { field: "many", code: "too-many", params: { max: 2 } },
    { field: "short", code: "too-short", params: { min: 2 } },
    { field: "small", code: "too-small", params: { min: 1 } },
    { field: "wide", code: "too-long", params: { max: 2 } },
  ]);
});

it.each([
  ["user", UserId, 36],
  ["client", ClientId, 512],
  ["public", PublicId, 43],
])("calls a %s ID of as many emoji as it has characters wrong, and not too long", (_, id, most) => {
  const { issue } = Result.getOrThrow(
    Result.flip(Schema.decodeUnknownResult(id, { errors: "all" })("🦊".repeat(most))),
  );

  expect(fieldIssues(issue)).toEqual([{ field: "", code: "invalid" }]);
});
