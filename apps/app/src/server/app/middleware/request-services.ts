import { ManagedRuntime } from "effect";
import type { MiddlewareHandler } from "hono";

import { withTracing } from "../../foundation/cloudflare-tracing.ts";
import { withinDeadline } from "../deadline.ts";
import type { AppEnv } from "../env.ts";
import type { ServicesFactory } from "../services.ts";
import { middleware } from "./known.ts";

// One set of services for each request, built on first use, and closed at its deadline at the
// latest. Workers cannot share a database socket between requests.
export const requestServices = (services: ServicesFactory): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const runtime = ManagedRuntime.make(withTracing(() => c.executionCtx, services(c.env)));

    c.set("runtime", runtime);

    await withinDeadline(c, next, () => runtime.dispose());
  });
