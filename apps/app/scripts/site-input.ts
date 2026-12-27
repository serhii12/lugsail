import { existsSync, globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

import { modeOf, ORIGINS } from "../hosting/modes.ts";
import { isAppAddress } from "../hosting/serving.ts";
import type { SiteAssets, SiteInput } from "../src/site/site.ts";
import { imageSize } from "./image-size.ts";

export const APP_DIR = join(import.meta.dirname, "..");

// The e2e mode has posts of its own, so the browser tests need none from the product.
export const contentDir = (mode: string): string =>
  join(APP_DIR, mode === "e2e" ? "e2e/content/blog" : "content/blog");

const readPostFiles = (folder: string): ReadonlyMap<string, string> =>
  new Map(
    globSync("**/*.md", { cwd: folder })
      .toSorted()
      .map((path) => [path.split(sep).join("/"), readFileSync(join(folder, path), "utf8")]),
  );

export const isPublicFile = (address: string): boolean =>
  !address.endsWith("/") && existsSync(join(APP_DIR, "public", address));

const sizeOf: SiteInput["sizeOf"] = (image) => {
  if (!image.startsWith("/") || !isPublicFile(image)) {
    throw new Error(`The image ${image} is not in public/. Start its address with a slash.`);
  }

  return imageSize(join(APP_DIR, "public", image));
};

export const siteInput = (mode: string, assets: SiteAssets): SiteInput => ({
  origin: ORIGINS[modeOf(mode)],
  assets,
  posts: readPostFiles(contentDir(mode)),
  sizeOf,
  isElsewhere: (address) => isAppAddress(address) || isPublicFile(address),
});
