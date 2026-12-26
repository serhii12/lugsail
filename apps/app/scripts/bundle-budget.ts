// Fails the build when the client bundle grows past its budget. Sizes are Brotli level 11,
// the way Cloudflare serves them. Run after a build:
//   node scripts/bundle-budget.ts [assets directory]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

import { Schema } from "effect";

import { Manifest, measure } from "./budget.ts";

const DEFAULT_ASSETS = ".cloudflare/output/v1/workers/default/assets";
const assets = process.argv[2] ?? DEFAULT_ASSETS;

const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest))(
  readFileSync(join(assets, ".vite/manifest.json"), "utf8"),
);

const brotli = (file: string): number =>
  brotliCompressSync(readFileSync(join(assets, file)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

const rows = measure(manifest, brotli);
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
