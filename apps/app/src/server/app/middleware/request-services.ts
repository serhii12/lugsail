import { Effect, Layer, ManagedRuntime } from "effect";
import type { MiddlewareHandler } from "hono";

import { JobWake } from "../../business/jobs/jobs.ts";
import { attempt } from "../../foundation/guard.ts";
import { type HostTracing, tracingLayer } from "../../foundation/tracing.ts";
import { withinDeadline } from "../deadline.ts";
import type { AppEnv } from "../env.ts";
import { allServices, type HostParts, type ServicesFactory } from "../services.ts";
import type { WakeJobs } from "../shell.ts";
import { middleware } from "./known.ts";

interface Host extends Partial<HostParts> {
  readonly wakeJobs?: WakeJobs | null;
  readonly tracing?: HostTracing | null;
}

// One set of services for each request, built on first use, and closed at its deadline at the
// latest. What a host shares between requests, such as a pool, is not closed with them.
export const requestServices = (
  services: ServicesFactory,
  { email = null, payments = null, wakeJobs = null, tracing = null }: Host = {},
): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const live = Layer.merge(
      allServices(c.env, services(c.env), { email, payments }),
      // The change is saved by now, so a host that cannot wake the jobs must not break the answer.
      Layer.succeed(JobWake)({ soon: Effect.sync(() => attempt(() => wakeJobs?.(c.env, c))) }),
    );

    const runtime = ManagedRuntime.make(
      tracing === null ? live : live.pipe(Layer.provideMerge(tracingLayer(tracing))),
    );

    c.set("runtime", runtime);

    await withinDeadline(c, next, () => runtime.dispose());
  });
