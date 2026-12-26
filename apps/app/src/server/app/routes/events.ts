// app: browser telemetry. Web Vitals arrive here and become fields on this request's wide
// event, so page speed sits in the same stream as API latency. Public: the sign-in page
// reports too. The API rate limit applies, keyed by IP for anonymous callers.
import { Schema } from "effect";
import { Hono } from "hono";

import { validJson } from "../decode.ts";
import type { AppEnv } from "../env.ts";
import { rateLimit } from "../middleware/rate-limit.ts";

const VitalEvent = Schema.Struct({
  name: Schema.Literals(["CLS", "FCP", "INP", "LCP", "TTFB"]),
  value: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
  rating: Schema.Literals(["good", "needs-improvement", "poor"]),
  navigationType: Schema.String.check(Schema.isMaxLength(32)),
  // The route pattern, never the full URL: no IDs or query strings in telemetry.
  route: Schema.String.check(Schema.isMaxLength(128)),
});

export const eventRoutes = new Hono<AppEnv>().post(
  "/",
  rateLimit("events", (env) => env.API_LIMITER),
  validJson(VitalEvent),
  (c) => {
    const vital = c.req.valid("json");

    c.var.event.set("vital_name", vital.name);
    c.var.event.set("vital_value", vital.value);
    c.var.event.set("vital_rating", vital.rating);
    c.var.event.set("vital_navigation", vital.navigationType);
    c.var.event.set("vital_route", vital.route);

    return c.body(null, 204);
  },
);
