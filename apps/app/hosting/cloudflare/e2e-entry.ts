// The Worker entry of the dev and e2e modes. The production entry is entry.ts, next to it.
import { tracing } from "cloudflare:workers";

import { liveServices } from "#database/cloudflare/composition";

import { createJobRunner } from "../../src/server/app/jobs.ts";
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

const jobs = cloudflareJobs<Env>(createJobRunner(host, localJobs));

const app = localApp<Env>({ ...host, wakeJobs: jobs.wake });

// Explicit parameter types, no `satisfies`: Env is inferred from cloudflare.config.ts.
// Checked in test/server/cloudflare-worker-types.test.ts instead.
export default {
  scheduled: jobs.scheduled,
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    app.fetch(request, env, ctx),
};
