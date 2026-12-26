import { describe, expect, it } from "vite-plus/test";

import { costProblems } from "../../scripts/cost-rules.ts";

describe("a public action that costs money", () => {
  const features = [
    {
      actions: [
        { name: "make_result", allowed: "anyone", costs: true },
        { name: "read_result", allowed: "anyone" },
        { name: "make_report", allowed: "signed-in", costs: true },
      ],
    },
  ];

  it("may not go live with the check against bots off", () => {
    expect(costProblems(features, false)).toEqual([
      "The public action make_result costs money, and BOT_CHECK in settings.ts is off.",
    ]);
    expect(costProblems(features, true)).toEqual([]);
  });
});
