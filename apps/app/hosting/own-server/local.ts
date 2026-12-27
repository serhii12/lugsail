import { localApp, localEmail, localJobs } from "../../src/server/e2e/app.ts";
import { modeOf } from "../modes.ts";
import type { OwnServerEnv } from "./env.ts";
import type { Program } from "./server.ts";

// The app of the dev and e2e modes, which signs anyone in.
export const local: Program = {
  mode: modeOf(import.meta.env.MODE),
  email: localEmail,
  jobs: localJobs,
  appOn: (host) => {
    const app = localApp<OwnServerEnv>(host);

    return {
      fetch: (request, env) =>
        app.fetch(request, {
          ...env,
          AUTH_ISSUER: "https://idp.e2e/",
          AUTH_CLIENT_SECRET: "e2e-client-secret",
          AUTH_ID_TOKEN_ALG: "ES256",
          RESEND_API_KEY: "local",
        }),
    };
  },
};
