import { Effect, Layer, ManagedRuntime } from "effect";
import type { Context, MiddlewareHandler } from "hono";

import { JobWake } from "../../business/jobs/jobs.ts";
import { attempt } from "../../foundation/guard.ts";
import { type HostTracing, tracingLayer } from "../../foundation/tracing.ts";
import { withinDeadline } from "../deadline.ts";
import type { AppEnv } from "../env.ts";
import type { ServicesFactory } from "../services.ts";
import { middleware } from "./known.ts";

// One set of services for each request, built on first use, and closed at its deadline at the
// latest. Workers cannot share a database socket between requests.
export const requestServices = (
  services: ServicesFactory,
  tracing: HostTracing | null = null,
  wakeJobs: ((c: Context<AppEnv>) => void) | null = null,
): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const live = Layer.merge(
      services(c.env),
      // The change is saved by now, so a host that cannot wake the jobs must not break the answer.
      Layer.succeed(JobWake)({ soon: Effect.sync(() => attempt(() => wakeJobs?.(c))) }),
    );

    const runtime = ManagedRuntime.make(
      tracing === null ? live : live.pipe(Layer.provideMerge(tracingLayer(tracing))),
    );

    c.set("runtime", runtime);

    await withinDeadline(c, next, () => runtime.dispose());
  });
