import { localApp, localEmail, localJobs, localPayments } from "../../src/server/e2e/app.ts";
import { LOCAL_SIGN_IN } from "../local-sign-in.ts";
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
    ...LOCAL_SIGN_IN,
    RESEND_API_KEY: "local",
    // This entry is never built for production.
    ...localStripe(mode === "dev" ? "dev" : "e2e", process.env),
  },
  appOn: (host) => localApp<OwnServerEnv>(host),
};
