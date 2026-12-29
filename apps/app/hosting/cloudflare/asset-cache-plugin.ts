import type { Plugin } from "vite-plus";

const MAX_RULES = 100;

const HASHED = /^assets\/.+-[\w-]{8}\.\w+$/u;

// One rule for each file, because Cloudflare gives a 404 the headers of a rule for all of /assets/.
// A file past the limit of Cloudflare keeps its default: the browser asks each time if it changed.
export const withAssetCache = (headers: string, files: ReadonlyArray<string>): string => {
  const room = MAX_RULES - headers.split("\n").filter((line) => line.startsWith("/")).length;

  return files
    .filter((name) => HASHED.test(name))
    .slice(0, Math.max(0, room))
    .map((name) => `\n/${name}\n  Cache-Control: public, max-age=31536000, immutable\n`)
    .reduce((text, rule) => text + rule, headers);
};

export const assetCachePlugin = (): Plugin => ({
  name: "asset-cache",
  enforce: "post",
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      const file = bundle["_headers"];

      if (file?.type === "asset") {
        file.source = withAssetCache(String(file.source), Object.keys(bundle));
      }
    },
  },
});
