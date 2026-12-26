import { parse } from "node:path";

import type { Host, ServingRules } from "./host.ts";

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
export const cloudflare: Host = {
  filesFor: (rules) =>
    new Map([
      ["_redirects", redirects(rules)],
      ["_headers", headers(rules)],
    ]),
};
