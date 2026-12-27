// api layer: the Worker entry. Wiring only, no logic.
import { tracing } from "cloudflare:workers";
import { stripePayments } from "virtual:payments";

import { liveServices } from "#database/composition";

import { BOT_CHECK, EMAIL, SIGN_IN } from "../../settings.ts";
import { createApp } from "./app/app.ts";
import { turnstile } from "./app/bot-check.ts";
import { cloudflareJobs } from "./app/cloudflare-jobs.ts";
import { resendEmail } from "./app/email.ts";
import { createJobRunner, readyJobs } from "./app/jobs.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";
import { envIdentityProvider } from "./app/oidc.ts";
import { cloudflareTracing } from "./foundation/cloudflare-tracing.ts";

const host = {
  services: liveServices,
  email: EMAIL === null ? null : resendEmail(EMAIL),
  payments: stripePayments === null ? null : stripePayments(),
  tracing: cloudflareTracing(tracing),
};

const jobs = cloudflareJobs(createJobRunner(host, readyJobs));

const app = createApp({
  ...host,
  signIn:
    SIGN_IN === null
      ? null
      : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
  botCheck: BOT_CHECK ? turnstile() : null,
  wakeJobs: jobs.wake,
});

export default { fetch: app.fetch, scheduled: jobs.scheduled } satisfies ExportedHandler<Env>;
