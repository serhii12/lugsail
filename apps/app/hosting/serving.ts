import { matcherOf } from "./addresses.ts";
import { APP_PATTERNS } from "./app-addresses.ts";
import { FILE_HEADERS } from "./headers.ts";
import { SERVER_PATHS, type ServingRules } from "./host.ts";

export const SERVING: ServingRules = {
  shell: "app-shell.html",
  appAddresses: APP_PATTERNS,
  headers: FILE_HEADERS,
};

export const isAppAddress = matcherOf(APP_PATTERNS);

export const isServerAddress = matcherOf([...SERVER_PATHS, "/__e2e/*"]);
