import { CLIENT_ROUTES } from "../src/server/app/routes/client-routes.ts";

// The address of a client route as a pattern: /_app/boards/$id is at /boards/:id.
export const patternOf = (route: string): string =>
  route
    .split("/")
    .filter((part) => !/^_|^\(.*\)$/u.test(part))
    .map((part) => part.replace(/_$/u, "").replace(/^\$$/u, "*").replace(/^\$/u, ":"))
    .join("/");

export const APP_PATTERNS: ReadonlyArray<string> = [
  ...new Set(CLIENT_ROUTES.map(patternOf).filter((pattern) => pattern !== "")),
];

const HOLES = new Map([["*", ".*"]]);

// Only `:name` and `*` are open. Every other sign of a pattern stands for itself.
export const matcherOf = (pattern: string): RegExp => {
  const parts = pattern
    .split(/(:\w+|\*)/u)
    .map((part) => (part.startsWith(":") ? "[^/]+" : (HOLES.get(part) ?? RegExp.escape(part))));

  return new RegExp(`^${parts.join("")}$`, "u");
};

const MATCHERS = APP_PATTERNS.map(matcherOf);

export const isAppAddress = (address: string): boolean =>
  MATCHERS.some((matcher) => matcher.test(address));
