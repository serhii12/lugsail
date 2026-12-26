import { expect, it } from "vite-plus/test";

import { tooling } from "../../database/d1/tooling.ts";

it.each([{}, { D1_DATABASE_ID: "" }])(
  "needs the ID of the production database: %j",
  async (env) => {
    expect(await tooling.deployProblems(env)).toEqual([
      "D1_DATABASE_ID has no value. Set it to the ID of the production database.",
    ]);
  },
);

it("passes with an ID", async () => {
  expect(await tooling.deployProblems({ D1_DATABASE_ID: "5b0c6a1e" })).toEqual([]);
});
