// The Worker entry. Wiring only, no logic.
import { tracing } from "cloudflare:workers";
import { stripePayments } from "virtual:payments";

import { liveServices } from "#database/cloudflare/composition";

import { BOT_CHECK, EMAIL, SIGN_IN } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { turnstile } from "../../src/server/app/bot-check.ts";
import { resendEmail } from "../../src/server/app/email.ts";
import { createJobRunner, readyJobs } from "../../src/server/app/jobs.ts";
import { remoteKeyResolver } from "../../src/server/app/middleware/authenticate.ts";
import { envIdentityProvider } from "../../src/server/app/oidc.ts";
import { releaseCheck } from "../../src/server/app/release.ts";
import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { callerAddress } from "./caller-address.ts";
import { cloudflareJobs } from "./jobs.ts";

const host = {
  services: liveServices,
  email: EMAIL === null ? null : resendEmail(EMAIL),
  payments: stripePayments === null ? null : stripePayments(),
  tracing: cloudflareTracing(tracing),
  callerAddress,
};

const jobs = cloudflareJobs<Env>({
  run: createJobRunner(host, readyJobs),
  isReady: releaseCheck<Env>(liveServices, {
    signIn: SIGN_IN !== null,
    botCheck: BOT_CHECK,
    email: EMAIL !== null,
    payments: host.payments !== null,
  }),
});

const app = createApp<Env>({
  ...host,
  signIn:
    SIGN_IN === null
      ? null
      : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
  botCheck: BOT_CHECK ? turnstile() : null,
  wakeJobs: jobs.wake,
});

export default { fetch: app.fetch, scheduled: jobs.scheduled } satisfies ExportedHandler<Env>;
