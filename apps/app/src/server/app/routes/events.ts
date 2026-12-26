// app: browser telemetry. Web Vitals arrive here and become fields on this request's wide
// event, so page speed sits in the same stream as API latency. Public: the sign-in page
// reports too. The API rate limit applies, keyed by IP for anonymous callers.
import { Schema } from "effect";
import { Hono } from "hono";
import { addresses } from "virtual:site";

import { DATA_PAGES, EVENTS } from "../../../site/names.ts";
import { validJson } from "../decode.ts";
import type { AppEnv } from "../env.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { CLIENT_ROUTES } from "./client-routes.ts";

const VitalEvent = Schema.Struct({
  name: Schema.Literals(["CLS", "FCP", "INP", "LCP", "TTFB"]),
  value: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
  rating: Schema.Literals(["good", "needs-improvement", "poor"]),
  // Closed lists: this route is public, so free text here would be a way to write to the log.
  navigationType: Schema.Literals([
    "navigate",
    "reload",
    "back-forward",
    "back-forward-cache",
    "prerender",
    "restore",
    "soft-navigation",
  ]),
  route: Schema.Literals(CLIENT_ROUTES),
});

const NamedEvent = Schema.Struct({
  name: Schema.Literals(EVENTS),
  page: Schema.Literals([...CLIENT_ROUTES, ...DATA_PAGES, ...addresses]),
});

export const eventRoutes = new Hono<AppEnv>()
  .use(rateLimit("events", (env) => env.API_LIMITER))
  .post("/", validJson(VitalEvent), (c) => {
    const vital = c.req.valid("json");

    c.var.event.set("vital_name", vital.name);
    c.var.event.set("vital_value", vital.value);
    c.var.event.set("vital_rating", vital.rating);
    c.var.event.set("vital_navigation", vital.navigationType);
    c.var.event.set("vital_route", vital.route);

    return c.body(null, 204);
  })
  .post("/named", validJson(NamedEvent), (c) => {
    const { name, page } = c.req.valid("json");

    c.var.event.set("event_name", name);
    c.var.event.set("event_page", page);

    return c.body(null, 204);
  });
