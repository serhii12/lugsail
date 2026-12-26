import { ManagedRuntime } from "effect";
import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../env.ts";
import type { ServicesFactory } from "../services.ts";

// Below the 30 seconds after which another request may take over an idempotency claim, so a
// request that still runs never loses its claim.
const REQUEST_DEADLINE_MS = 15_000;

// One set of services for each request, built on first use. Workers cannot share a database
// socket between requests.
export const requestServices =
  (services: ServicesFactory): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const runtime = ManagedRuntime.make(services(c.env));

    c.set("runtime", runtime);
    c.set("deadline", Date.now() + REQUEST_DEADLINE_MS);

    try {
      await next();
    } finally {
      await runtime.dispose();
    }
  };
