import type { Plugin } from "vite-plus";

import { HASHED_FILE, IMMUTABLE } from "../headers.ts";

const MAX_RULES = 100;
const MAX_LINE = 2_000;

// A star and a colon make a rule for other addresses too. The rest does not stay as it is in a URL.
const NOT_IN_A_RULE = /[*:?#%\\\s]/u;

// Cloudflare drops a line that is too long, and gives the header below it to the rule above it.
const fitsInRule = (name: string): boolean =>
  `/${name}`.length <= MAX_LINE && !NOT_IN_A_RULE.test(name);

const isPublicPageFile = (name: string): boolean => name.startsWith("site/");

// One rule for each file, because Cloudflare gives a 404 the headers of a rule for a whole folder.
// A file with no rule keeps its default: the browser asks each time if it changed.
const withAssetCache = (headers: string, files: ReadonlyArray<string>) => {
  const rules = headers.split("\n").filter((line) => /^[^\s#]/u.test(line)).length;
  const hashed = files.filter((name) => HASHED_FILE.test(name));

  const fitting = hashed.filter(fitsInRule);

  const cached = [
    ...fitting.filter(isPublicPageFile),
    ...fitting.filter((name) => !isPublicPageFile(name)),
  ].slice(0, Math.max(0, MAX_RULES - rules));

  return {
    headers: cached
      .map((name) => `\n/${name}\n  Cache-Control: ${IMMUTABLE}\n`)
      .reduce((text, rule) => text + rule, headers),
    skipped: hashed.length - cached.length,
  };
};

export const assetCachePlugin = (): Plugin => ({
  name: "asset-cache",
  enforce: "post",
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      const file = bundle["_headers"];

      if (file?.type === "asset") {
        const { headers, skipped } = withAssetCache(String(file.source), Object.keys(bundle));

        file.source = headers;

        if (skipped > 0) {
          this.warn(
            `Files with no long cache: ${skipped}. Cloudflare reads at most ${MAX_RULES} rules in _headers, and each file needs one. A rule has at most ${MAX_LINE} characters, and its file no space and none of * : ? # % \\ in its name. They still work, but a browser asks for them again on each visit.`,
          );
        }
      }
    },
  },
});
