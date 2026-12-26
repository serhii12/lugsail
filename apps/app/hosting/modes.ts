import { PRODUCTION_ORIGIN } from "../settings.ts";

export type LocalMode = "dev" | "e2e";

export type Mode = LocalMode | "production";

// The two local modes sign in with a fake provider, so they need no account.
export const ORIGINS: Readonly<Record<Mode, string>> = {
  production: PRODUCTION_ORIGIN,
  dev: "http://localhost:5173",
  e2e: "http://localhost:4173",
};

// A typo such as "prod" must stop, or it would build the fake sign-in for production. `cf` gives
// no mode when a command only reads the config.
export const modeOf = (mode = "production"): Mode => {
  if (mode === "production" || mode === "dev" || mode === "e2e") {
    return mode;
  }

  throw new Error(`Unknown mode "${mode}". Use production, dev or e2e.`);
};
