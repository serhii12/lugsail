// Tracing on Cloudflare: puts Effect's spans in one tree with the spans that Cloudflare makes.
import { tracing as platform } from "cloudflare:workers";
import { Exit, Option, Predicate, Tracer } from "effect";

import type { HostTracing } from "./tracing.ts";

// When the platform refuses a call, the request goes on without that span.
const attempt = <A>(call: () => A): A | undefined => {
  try {
    return call();
  } catch {
    return undefined;
  }
};

class CloudflareSpan extends Tracer.NativeSpan {
  readonly platform: Span;

  constructor(options: ConstructorParameters<typeof Tracer.NativeSpan>[0], span: Span) {
    super(options);
    this.platform = span;
  }

  override attribute(...[key, value]: Parameters<Tracer.Span["attribute"]>): void {
    super.attribute(key, value);

    if (Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)) {
      attempt(() => this.platform.setAttribute(key, value));
    }
  }

  override end(...[endTime, exit]: Parameters<Tracer.Span["end"]>): void {
    super.end(endTime, exit);

    if (Exit.isFailure(exit)) {
      attempt(() => this.platform.setStatus({ code: "error" }));
    }

    attempt(() => {
      this.platform.end();
    });
  }
}

const platformOf = (span: Tracer.AnySpan | undefined): Span | undefined =>
  span instanceof CloudflareSpan ? span.platform : undefined;

// Runs the work even when the platform refuses to make the span active.
const under = <A>(tracing: Tracing, span: Span, work: () => A): A => {
  let started = false;

  try {
    return tracing.withActiveSpan(span, () => {
      started = true;

      return work();
    });
  } catch (error) {
    if (started) {
      throw error;
    }

    return work();
  }
};

export const cloudflareTracing = (tracing: Tracing = platform): HostTracing => ({
  tracer: Tracer.make({
    span: (options) => {
      const parent = platformOf(Option.getOrUndefined(options.parent));
      const start = () => tracing.startSpan(options.name);
      const span = attempt(() => (parent === undefined ? start() : under(tracing, parent, start)));

      return span === undefined
        ? new Tracer.NativeSpan(options)
        : new CloudflareSpan(options, span);
    },
    // Each step of a program runs under its own span, so what it calls becomes a child of it.
    context: (step, fiber) => {
      const span = platformOf(fiber.cache.span);
      const run = () => step["~effect/Effect/evaluate"](fiber);

      return span === undefined ? run() : under(tracing, span, run);
    },
  }),
  addTraceId: (event) => {
    event.set("cf_trace_id", attempt(() => tracing.getActiveSpan()?.spanContext().traceId) ?? null);
  },
});
