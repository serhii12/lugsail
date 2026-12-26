import { ManagedRuntime } from "effect";
import type { MiddlewareHandler } from "hono";

import { withinDeadline } from "../deadline.ts";
import type { AppEnv } from "../env.ts";
import type { ServicesFactory } from "../services.ts";

// One set of services for each request, built on first use, and closed at its deadline at the
// latest. Workers cannot share a database socket between requests.
export const requestServices =
  (services: ServicesFactory): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const runtime = ManagedRuntime.make(services(c.env));

    c.set("runtime", runtime);

    await withinDeadline(c, next, () => runtime.dispose());
  };
