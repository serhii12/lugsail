// api layer: the Worker entry. Wiring only, no logic.
import { tracing } from "cloudflare:workers";

import { liveServices } from "#database/composition";

import { BOT_CHECK, SIGN_IN } from "../../settings.ts";
import { createApp } from "./app/app.ts";
import { turnstile } from "./app/bot-check.ts";
import { cloudflareJobs } from "./app/cloudflare-jobs.ts";
import { createJobRunner, readyJobs } from "./app/jobs.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";
import { envIdentityProvider } from "./app/oidc.ts";
import { cloudflareTracing } from "./foundation/cloudflare-tracing.ts";

const host = { services: liveServices, tracing: cloudflareTracing(tracing) };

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
