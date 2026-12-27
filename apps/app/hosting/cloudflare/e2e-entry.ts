// The Worker entry of the dev and e2e modes. The production entry is entry.ts, next to it.
import { tracing } from "cloudflare:workers";

import { liveServices } from "#database/cloudflare/composition";

import { SIGN_IN } from "../../settings.ts";
import { createJobRunner } from "../../src/server/app/jobs.ts";
import { releaseCheck } from "../../src/server/app/release.ts";
import { localApp, localEmail, localJobs, localPayments } from "../../src/server/e2e/app.ts";
import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { callerAddress } from "./caller-address.ts";
import { cloudflareJobs } from "./jobs.ts";

const host = {
  services: liveServices,
  email: localEmail,
  payments: localPayments,
  tracing: cloudflareTracing(tracing),
  callerAddress,
};

// The same features as the app of the local modes: it always has mail and payments.
const jobs = cloudflareJobs<Env>({
  run: createJobRunner(host, localJobs),
  isReady: releaseCheck<Env>(liveServices, {
    signIn: SIGN_IN !== null,
    botCheck: false,
    email: true,
    payments: true,
  }),
});

const app = localApp<Env>({ ...host, wakeJobs: jobs.wake });

// Explicit parameter types, no `satisfies`: Env is inferred from cloudflare.config.ts.
// Checked in test/server/cloudflare-worker-types.test.ts instead.
export default {
  scheduled: jobs.scheduled,
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    app.fetch(request, env, ctx),
};
