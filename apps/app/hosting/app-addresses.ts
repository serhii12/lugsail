import { CLIENT_ROUTES } from "../src/server/app/routes/client-routes.ts";

export const patternOf = (route: string): string =>
  route
    .split("/")
    .filter((part) => !/^_|^\(.*\)$/u.test(part))
    .map((part) => part.replace(/_$/u, "").replace(/^\$$/u, "*").replace(/^\$/u, ":"))
    .join("/");

export const APP_PATTERNS: ReadonlyArray<string> = [
  ...new Set(CLIENT_ROUTES.map(patternOf).filter((pattern) => pattern !== "")),
];
