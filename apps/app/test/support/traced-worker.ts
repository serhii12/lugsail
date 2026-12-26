import { tracing } from "cloudflare:workers";

import type { ServicesFactory } from "../../src/server/app/services.ts";
import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { tracedApp } from "./traced-app.ts";

export const tracedWorker = (services: ServicesFactory): ExportedHandler<Env> => ({
  fetch: tracedApp({
    services,
    tracing: cloudflareTracing(tracing),
    callOut: async () => {
      await fetch("https://other.test/answer");
    },
  }).fetch,
});
