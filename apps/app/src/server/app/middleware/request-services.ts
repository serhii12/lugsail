import { Layer, ManagedRuntime } from "effect";
import type { MiddlewareHandler } from "hono";

import { type HostTracing, tracingLayer } from "../../foundation/tracing.ts";
import { withinDeadline } from "../deadline.ts";
import type { AppEnv } from "../env.ts";
import type { ServicesFactory } from "../services.ts";
import { middleware } from "./known.ts";

// One set of services for each request, built on first use, and closed at its deadline at the
// latest. What a host shares between requests, such as a pool, is not closed with them.
export const requestServices = (
  services: ServicesFactory,
  tracing: HostTracing | null = null,
): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const runtime = ManagedRuntime.make(
      tracing === null
        ? services(c.env)
        : services(c.env).pipe(Layer.provideMerge(tracingLayer(tracing))),
    );

    c.set("runtime", runtime);

    await withinDeadline(c, next, () => runtime.dispose());
  });
