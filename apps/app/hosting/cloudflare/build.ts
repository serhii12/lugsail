import { parse } from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";

import type { Host, ServingRules } from "../host.ts";
import { cronPlugin } from "./cron-plugin.ts";
import { settingsPlugin } from "./settings-plugin.ts";
import { localStatePath } from "./state.ts";

// A status of 200 shows the shell and keeps the address.
const redirects = ({ shell, appAddresses }: ServingRules): string =>
  appAddresses.map((address) => `${address} /${parse(shell).name} 200\n`).join("");

const headers = (rules: ServingRules): string =>
  [...rules.headers]
    .map(([address, values]) =>
      [address, ...Object.entries(values).map(([name, value]) => `  ${name}: ${value}`)].join("\n"),
    )
    .join("\n\n")
    .concat("\n");

// The 404 is a setting: `notFoundHandling` in cloudflare.config.ts.
export const host: Host = {
  filesFor: (rules) =>
    new Map([
      ["_redirects", redirects(rules)],
      ["_headers", headers(rules)],
    ]),

  // The plugin reads cloudflare.config.ts, so the Worker settings live in one place.
  pluginsFor: (mode) => [
    settingsPlugin(),
    mode === "dev" && cronPlugin(),
    cloudflare({ persistState: { path: localStatePath(mode === "e2e" ? "e2e" : "dev") } }),
  ],

  output: {
    client: ".cloudflare/output/v1/workers/default/assets",
    server: ".cloudflare/output/v1/workers/default/bundle",
  },

  startCommand: (port) => `vp preview --mode e2e --port ${port} --strictPort`,
};
