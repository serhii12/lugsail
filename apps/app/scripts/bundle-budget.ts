// Fails the build when the client bundle grows past its budget. Sizes are Brotli level 11,
// the way Cloudflare serves them. Run after a build:
//   node scripts/bundle-budget.ts [assets directory]
import { globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

import { Schema } from "effect";

import { type BudgetRow, BUDGETS, Manifest, measure } from "./budget.ts";

const DEFAULT_ASSETS = ".cloudflare/output/v1/workers/default/assets";
const assets = process.argv[2] ?? DEFAULT_ASSETS;

const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest))(
  readFileSync(join(assets, ".vite/manifest.json"), "utf8"),
);

const brotli = (file: string): number =>
  brotliCompressSync(readFileSync(join(assets, file)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

const publicScripts = globSync("site/*.js", { cwd: assets });

if (publicScripts.length === 0) {
  throw new Error("The build has no script for the public pages, so there is nothing to measure.");
}

const rows: ReadonlyArray<BudgetRow> = [
  ...measure(manifest, brotli),
  {
    name: "public page JS (raw)",
    bytes: publicScripts.reduce((total, file) => total + statSync(join(assets, file)).size, 0),
    limit: BUDGETS.publicJs,
  },
  ...globSync("site/*.css", { cwd: assets }).map((file) => ({
    name: "public page CSS",
    bytes: brotli(file),
    limit: BUDGETS.css,
  })),
];

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} kB`;
let failed = false;

for (const row of rows) {
  const over = row.bytes > row.limit;

  failed ||= over;
  console.log(
    `${over ? "OVER" : "ok  "}  ${kb(row.bytes).padStart(9)} / ${kb(row.limit).padStart(8)}  ${row.name}`,
  );
}

if (failed) {
  console.error(
    "Bundle budget exceeded. Split the route, drop a dependency, or raise the budget in review.",
  );
  process.exitCode = 1;
}
