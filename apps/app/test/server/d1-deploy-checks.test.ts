import { describe, expect, it } from "vite-plus/test";

import { databaseFor } from "../../database/d1/cloudflare/binding.ts";
import { idProblems } from "../../database/d1/cloudflare/deploy-checks.ts";
import { deploy } from "../../database/d1/cloudflare/deploy.ts";
import { placeholderProblems } from "../../hosting/cloudflare/deploy-rules.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";

const ID = "5b0c6a1e-7d3f-4c52-9a86-0f1e2d3c4b5a";

describe("the production D1 ID", () => {
  it.each(["00000000-0000-0000-0000-000000000000", "harbor-db"])("is not %j", (id) => {
    expect(idProblems(id)).toEqual([
      "The production D1 ID is not a real one. Create the database, then put its ID in database/d1/cloudflare/binding.ts.",
    ]);
  });

  it("passes when it is real", () => {
    expect(idProblems(ID)).toEqual([]);
    expect(placeholderProblems({ DB: { type: "d1", id: ID } })).toEqual([]);
    expect(placeholderProblems({ DB: { type: "d1", id: PLACEHOLDERS[1] } })).toHaveLength(1);
  });

  it("is checked where the Worker reads it", async () => {
    const { id } = databaseFor("production").binding;

    expect(await deploy.deployProblems({})).toEqual(idProblems(id ?? ""));
  });
});
