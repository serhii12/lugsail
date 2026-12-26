// The budget walks the manifest the way the browser loads it.
import { describe, expect, it } from "vite-plus/test";

import { BUDGETS, type Manifest, measure } from "../../scripts/budget.ts";

const manifest: Manifest = {
  "index.html": {
    file: "assets/index.js",
    isEntry: true,
    imports: ["_vendor.js"],
    css: ["assets/index.css"],
  },
  "_vendor.js": { file: "assets/vendor.js" },
  "_shared.js": { file: "assets/shared.js", imports: ["_vendor.js"] },
  "routes/a.tsx": { file: "assets/a.js", isDynamicEntry: true, imports: ["_shared.js"] },
  "routes/b.tsx": { file: "assets/b.js", isDynamicEntry: true, imports: ["_shared.js"] },
};

const SIZES = new Map([
  ["assets/index.js", 100],
  ["assets/vendor.js", 1_000],
  ["assets/shared.js", 30],
  ["assets/a.js", 5],
  ["assets/b.js", 7],
  ["assets/index.css", 40],
]);

const rows = measure(manifest, (file) => SIZES.get(file) ?? 0);
const row = (name: string) => rows.find((candidate) => candidate.name === name);

describe("measure", () => {
  it("counts the entry and its static imports as cold JS", () => {
    expect(row("cold JS (entry + static imports)")).toEqual({
      name: "cold JS (entry + static imports)",
      bytes: 1_100,
      limit: BUDGETS.coldJs,
    });
  });

  it("charges a route only for what the cold load does not have", () => {
    // shared.js counts for each route that needs it. vendor.js is already loaded.
    expect(row("route routes/a.tsx")?.bytes).toBe(35);
    expect(row("route routes/b.tsx")?.bytes).toBe(37);
  });

  it("totals the CSS", () => {
    expect(row("CSS (all)")?.bytes).toBe(40);
  });
});
