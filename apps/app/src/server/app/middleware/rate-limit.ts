// app: per-caller limits on Cloudflare's rate limiting binding.
// Keyed by user, or IP when anonymous. Counters are per Cloudflare location, not global:
// a caller who reaches many locations gets the limit in each. This stops bursts. A hard
// cap per account needs a global count, for example in the database.
import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../env.ts";
import { problem } from "../problem.ts";
import { middleware } from "./known.ts";

export const rateLimit = (
  scope: string,
  limiter: (env: Env) => RateLimit,
): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const caller = c.var.principal?.userId ?? c.req.header("cf-connecting-ip") ?? "anonymous";
    const outcome = await limiter(c.env).limit({ key: `${scope}:${caller}` });

    if (!outcome.success) {
      c.var.event.set("rate_limited", scope);

      return problem(c, {
        status: 429,
        code: "rate-limited",
        headers: { "Retry-After": "60" },
      });
    }

    return next();
  });
