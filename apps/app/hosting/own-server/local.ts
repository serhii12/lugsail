import { localApp, localEmail, localJobs, localPayments } from "../../src/server/e2e/app.ts";
import { localStripe } from "../local-stripe.ts";
import { modeOf } from "../modes.ts";
import type { OwnServerEnv } from "./env.ts";
import type { Program } from "./server.ts";

const mode = modeOf(import.meta.env.MODE);

// The app of the dev and e2e modes, which signs anyone in.
export const local: Program = {
  mode,
  email: localEmail,
  payments: localPayments,
  jobs: localJobs,
  env: {
    AUTH_ISSUER: "https://idp.e2e/",
    AUTH_CLIENT_SECRET: "e2e-client-secret",
    AUTH_ID_TOKEN_ALG: "ES256",
    RESEND_API_KEY: "local",
    // This entry is never built for production.
    ...localStripe(mode === "dev" ? "dev" : "e2e", process.env),
  },
  appOn: (host) => localApp<OwnServerEnv>(host),
};
