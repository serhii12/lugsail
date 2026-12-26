// client: trace context and Web Vitals. One trace ID per page load joins the browser's
// requests to the server's wide events. Vitals go to /api/events with the route pattern
// only, never the full URL.
import { type Metric, onCLS, onFCP, onINP, onLCP, onTTFB } from "web-vitals";

import type { EventName } from "../site/names.ts";

const hex = (bytes: number): string =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const pageTraceId = hex(16);

// W3C traceparent: version, trace ID, a new span ID per request, sampled.
export const traceHeaders = () => ({
  traceparent: `00-${pageTraceId}-${hex(8)}-01`,
});

type Report = Readonly<Record<string, string | number>>;

// Without the session cookie, so a report never says who made it. keepalive lets it finish while
// the page unloads. One that fails or takes too long is lost in silence: the person did not ask for
// it, and nothing in the app depends on the answer.
const report = (path: string, body: Report): void => {
  void fetch(path, {
    method: "POST",
    keepalive: true,
    credentials: "omit",
    signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json", ...traceHeaders() },
    body: JSON.stringify(body),
  }).catch(() => undefined);
};

// `page` is the pattern of a route, never an address with an ID.
export const reportEvent = (name: EventName, page: string): void => {
  report("/api/events/named", { name, page });
};

export const reportWebVitals = (currentRoute: () => string): void => {
  const send = ({ name, value, rating, navigationType }: Metric) => {
    report("/api/events", { name, value, rating, navigationType, route: currentRoute() });
  };

  onCLS(send);
  onFCP(send);
  onINP(send);
  onLCP(send);
  onTTFB(send);
};
