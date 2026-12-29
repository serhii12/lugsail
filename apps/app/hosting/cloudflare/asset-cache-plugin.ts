import type { Plugin } from "vite-plus";

const MAX_RULES = 100;

const HASHED = /^assets\/.+-[\w-]{8}\.\w+$/u;

// One rule for each file, because Cloudflare gives a 404 the headers of a rule for all of /assets/.
// A file past the limit of Cloudflare keeps its default: the browser asks each time if it changed.
const withAssetCache = (headers: string, files: ReadonlyArray<string>) => {
  const rules = headers.split("\n").filter((line) => /^[^\s#]/u.test(line)).length;
  const hashed = files.filter((name) => HASHED.test(name));
  const cached = hashed.slice(0, Math.max(0, MAX_RULES - rules));

  return {
    headers: cached
      .map((name) => `\n/${name}\n  Cache-Control: public, max-age=31536000, immutable\n`)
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
            `Files in /assets/ with no long cache: ${skipped}. Cloudflare reads at most ${MAX_RULES} rules in _headers, and each file needs one. They still work, but a browser asks for them again on each visit.`,
          );
        }
      }
    },
  },
});
