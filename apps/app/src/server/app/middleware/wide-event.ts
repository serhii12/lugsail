// app: outermost middleware. Sets the request ID first, so every later line carries it,
// including rejected logins. Emits one wide event when the response is ready.
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";

import { attempt } from "../../foundation/guard.ts";
import { createWideEvent, emit } from "../../foundation/telemetry.ts";
import type { HostTracing } from "../../foundation/tracing.ts";
import type { AppEnv } from "../env.ts";
import { middleware } from "./known.ts";

// W3C Trace Context: version 00, a 32-hex trace ID, a 16-hex parent ID, flags.
const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/u;

// The browser starts the trace. Its trace ID joins the client and server sides of one action.
const traceIdOf = (header: string | undefined): string | null =>
  TRACEPARENT.exec(header ?? "")?.[1] ?? null;

// The pattern of the route, such as /api/v1/me. Middleware matches too, under the method ALL
// and a pattern such as /api/*, so it is skipped. Null when no route matched.
const routeOf = (c: Context<AppEnv>): string | null =>
  matchedRoutes(c).findLast((route) => route.method !== "ALL")?.path ?? null;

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
      // Support asks for this ID. It finds the one log line for the request.
      c.header("X-Request-Id", requestId);
      event.set("route", routeOf(c));
      event.set("status", c.res.status);
      event.set("duration_ms", Date.now() - started);
      emit(event);
    }
  });
