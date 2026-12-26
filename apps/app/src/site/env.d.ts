// Made by scripts/site-plugin.ts: what the build of the public pages leaves for the server.
declare module "virtual:site" {
  import type { SiteAssets } from "./site.ts";

  export const assets: SiteAssets;
  export const addresses: ReadonlyArray<string>;
}
