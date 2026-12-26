// client: trace context and Web Vitals. One trace ID per page load joins the browser's
// requests to the server's wide events. Vitals go to /api/events with the route pattern
// only, never the full URL.
import { type Metric, onCLS, onFCP, onINP, onLCP, onTTFB } from "web-vitals";

const hex = (bytes: number): string =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const pageTraceId = hex(16);

// W3C traceparent: version, trace ID, a new span ID per request, sampled.
export const traceHeaders = () => ({
  traceparent: `00-${pageTraceId}-${hex(8)}-01`,
});

export const reportWebVitals = (currentRoute: () => string): void => {
  const send = (metric: Metric) => {
    const body = JSON.stringify({
      name: metric.name,
      value: metric.value,
      rating: metric.rating,
      navigationType: metric.navigationType,
      route: currentRoute(),
    });

    // keepalive lets the request finish while the page unloads.
    void fetch("/api/events", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...traceHeaders() },
      body,
    }).catch(() => undefined);
  };

  onCLS(send);
  onFCP(send);
  onINP(send);
  onLCP(send);
  onTTFB(send);
};
