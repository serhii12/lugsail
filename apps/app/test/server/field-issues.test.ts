import { Result, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { type FieldIssue, fieldIssues } from "../../src/server/foundation/field-issues.ts";

const Order = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(5)),
  tags: Schema.Array(Schema.String.check(Schema.isMaxLength(3))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(2),
  ),
  count: Schema.Finite.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(9),
    Schema.isMultipleOf(1),
  ),
  score: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
  above: Schema.Finite.check(Schema.isGreaterThan(0)),
  color: Schema.Literals(["red", "blue"]),
  page: Schema.FiniteFromString.check(Schema.isLessThanOrEqualTo(3)),
  buyer: Schema.Struct({ email: Schema.String.check(Schema.isPattern(/@/u)) }),
});

const GOOD = {
  name: "Ana",
  tags: ["a"],
  count: 3,
  score: 5,
  above: 1,
  color: "red",
  page: "1",
  buyer: { email: "a@example.com" },
};

const issuesFor = (change: Partial<Record<keyof typeof GOOD | "extra", Schema.Json>>) =>
  Result.match(
    Schema.decodeUnknownResult(Order, { errors: "all", onExcessProperty: "error" })({
      ...GOOD,
      ...change,
    }),
    {
      onSuccess: (): ReadonlyArray<FieldIssue> => [],
      onFailure: ({ issue }) => fieldIssues(issue),
    },
  );

describe("fieldIssues", () => {
  it.each([
    [{ name: "A" }, { field: "name", code: "too-short", params: { min: 2 } }],
    [{ name: "Anabel" }, { field: "name", code: "too-long", params: { max: 5 } }],
    [{ tags: [] }, { field: "tags", code: "too-few", params: { min: 1 } }],
    [{ tags: ["a", "b", "c"] }, { field: "tags", code: "too-many", params: { max: 2 } }],
    [{ tags: ["long"] }, { field: "tags.0", code: "too-long", params: { max: 3 } }],
    [{ count: 0 }, { field: "count", code: "too-small", params: { min: 1 } }],
    [{ count: 10 }, { field: "count", code: "too-large", params: { max: 9 } }],
    [{ count: 1.5 }, { field: "count", code: "invalid" }],
    [{ score: 11 }, { field: "score", code: "out-of-range", params: { min: 0, max: 10 } }],
    // "0 or more" would be wrong here, so the general code is right.
    [{ above: 0 }, { field: "above", code: "invalid" }],
    [{ color: "green" }, { field: "color", code: "invalid" }],
    [{ page: "x" }, { field: "page", code: "invalid" }],
    [{ page: "4" }, { field: "page", code: "too-large", params: { max: 3 } }],
    [{ buyer: { email: "x" } }, { field: "buyer.email", code: "invalid" }],
    [{ buyer: {} }, { field: "buyer.email", code: "required" }],
    [{ extra: 1 }, { field: "extra", code: "unexpected" }],
  ])("for %j is %j", (change, expected) => {
    expect(issuesFor(change)).toEqual([expected]);
  });

  it("reports every bad field at once", () => {
    expect(issuesFor({ name: "A", color: "green" }).map(({ field }) => field)).toEqual([
      "name",
      "color",
    ]);
  });
});
