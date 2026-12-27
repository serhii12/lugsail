import { bindings } from "cf/config";
import { Miniflare } from "miniflare";
import { afterAll } from "vite-plus/test";

import type { RateLimiter } from "../../hosting/host.ts";
import { LIMIT, rateLimiterContract } from "../contracts/rate-limiter.ts";

const miniflare = new Miniflare({
  workers: [
    {
      config: {
        name: "limits",
        compatibilityDate: "2026-12-17",
        env: {
          LIMITER: bindings.rateLimit({ namespace: "1", simple: { limit: LIMIT, period: 60 } }),
        },
      },
      legacy: { serviceWorkerScript: "addEventListener('fetch', () => {});" },
    },
  ],
});

afterAll(() => miniflare.dispose());

rateLimiterContract(async () => {
  const { LIMITER } = await miniflare.getBindings<{ LIMITER: RateLimiter }>();

  return LIMITER;
});
