import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";

import { attempt } from "../../foundation/guard.ts";
import { createWideEvent, emit } from "../../foundation/telemetry.ts";
import type { HostTracing } from "../../foundation/tracing.ts";
import type { AppEnv } from "../env.ts";
import { middleware } from "./known.ts";

const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/u;

const traceIdOf = (header: string | undefined): string | null =>
  TRACEPARENT.exec(header ?? "")?.[1] ?? null;

// Middleware matches too, under the method ALL and a pattern such as /api/*, so it is skipped.
const routeOf = (c: Context<AppEnv>): string | null =>
  matchedRoutes(c).findLast((route) => route.method !== "ALL")?.path ?? null;

// Outermost, so that every later line carries the request ID, including rejected logins.
export const wideEvent = (tracing: HostTracing | null = null): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const started = Date.now();
    const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();

    const event = createWideEvent({
      request_id: requestId,
      method: c.req.method,
      version: c.env.VERSION.id,
      trace_id: traceIdOf(c.req.header("traceparent")),
    });

    if (tracing !== null) {
      event.set("host_trace_id", attempt(() => tracing.traceId()) ?? null);
    }

    c.set("requestId", requestId);
    c.set("event", event);

    try {
      await next();
    } finally {
      c.header("X-Request-Id", requestId);
      event.set("route", routeOf(c));
      event.set("status", c.res.status);
      event.set("duration_ms", Date.now() - started);
      emit(event);
    }
  });
