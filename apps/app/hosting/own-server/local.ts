import { localApp, localEmail, localJobs } from "../../src/server/e2e/app.ts";
import { LOCAL_SIGN_IN } from "../local-sign-in.ts";
import { modeOf } from "../modes.ts";
import type { OwnServerEnv } from "./env.ts";
import type { Program } from "./server.ts";

// The app of the dev and e2e modes, which signs anyone in.
export const local: Program = {
  mode: modeOf(import.meta.env.MODE),
  email: localEmail,
  jobs: localJobs,
  env: {
    ...LOCAL_SIGN_IN,
    RESEND_API_KEY: "local",
  },
  appOn: (host) => localApp<OwnServerEnv>(host),
};
