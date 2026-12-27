import { describe, expect, it } from "vite-plus/test";

import { messageProblems, type MessageTree } from "../../scripts/message-rules.ts";

const problemsIn = (language: string, english: MessageTree, messages: MessageTree) =>
  messageProblems({ language: "en", messages: english }, [{ language, messages }]);

const COUNT = "{n, plural, one {#} other {#}}";

describe("the check of the message files", () => {
  it.each([
    ["es", COUNT, "uno", "must use {n}"],
    ["es", "one", "{n}", "uses {n}, and the English text does not"],
    ["ja", COUNT, "{n, selectordinal, other {#}}", "uses {n} as an order"],
    ["es", COUNT, "{n} {n, plural, one {#} many {#} other {#}}", "Give each its own name"],
    ["es", COUNT, "{n, plural, one {#} other {#}}", 'no "many" form'],
    ["ja", COUNT, "{n, plural, =0 {#} oen {#} other {#}}", 'a form "oen"'],
    ["ja", COUNT, "{n, plural, offset:1 other {#}}", "cannot compare yet"],
    ["ja", "{x, date}", "{x, date}", "cannot compare yet"],
    ["ja", "a", "{", "is not a valid message"],
    ["ja", "a", " ", "is empty"],
  ])("refuses in %s for %j the text %j", (language, english, text, problem) => {
    expect(problemsIn(language, { a: english }, { a: text })).toContainEqual(
      expect.stringContaining(problem),
    );
  });

  it("finds every key that is missing, unknown, empty or impossible to read", () => {
    const problems = problemsIn("ja", { a: "x", b: "x" }, { a: "x", c: "x", d: {}, "e.f": "x" });

    // In the order of the checks: names first, then what is missing, then what is unknown.
    expect(problems.map((problem) => /"([^"]+)"/u.exec(problem)?.[1])).toEqual([
      "d",
      "e.f",
      "b",
      "c",
      "e.f",
    ]);
  });

  it.each([
    ["xx", "does not know"],
    ["en-ZZ", "to en.json"],
    ["en-u-ca-gregory", "to en.json"],
  ])("refuses a file named %s", (language, problem) => {
    expect(problemsIn(language, { a: "x" }, { a: "x" })).toEqual([
      expect.stringContaining(problem),
    ]);
  });
});
