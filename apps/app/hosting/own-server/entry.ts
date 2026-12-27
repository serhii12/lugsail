// The entry of the image. Wiring only, no logic.
import { stripePayments } from "virtual:payments";

import { BOT_CHECK, EMAIL, SIGN_IN } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { turnstile } from "../../src/server/app/bot-check.ts";
import { resendEmail } from "../../src/server/app/email.ts";
import { readyJobs } from "../../src/server/app/jobs.ts";
import { remoteKeyResolver } from "../../src/server/app/middleware/authenticate.ts";
import { envIdentityProvider } from "../../src/server/app/oidc.ts";
import type { OwnServerEnv } from "./env.ts";
import { main } from "./main.ts";

await main(
  {
    mode: "production",
    email: EMAIL === null ? null : resendEmail(EMAIL),
    payments: stripePayments === null ? null : stripePayments(),
    jobs: readyJobs,
    appOn: (host) =>
      createApp<OwnServerEnv>({
        ...host,
        signIn:
          SIGN_IN === null
            ? null
            : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
        botCheck: BOT_CHECK ? turnstile() : null,
      }),
  },
  import.meta.dirname,
);
