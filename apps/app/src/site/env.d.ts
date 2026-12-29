// Made by scripts/site-plugin.ts.
declare module "virtual:site" {
  import type { SiteAssets } from "./site.ts";

  export const assets: SiteAssets;
  export const addresses: ReadonlyArray<string>;
}
