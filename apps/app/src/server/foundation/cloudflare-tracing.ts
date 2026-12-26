// Tracing on Cloudflare: puts Effect's spans in one tree with the spans that Cloudflare makes.
import { Exit, Option, Predicate, Tracer } from "effect";

import { attempt, doInside } from "./guard.ts";
import type { HostTracing } from "./tracing.ts";

type Platform = Pick<Tracing, "startSpan" | "withActiveSpan" | "getActiveSpan">;

class CloudflareSpan extends Tracer.NativeSpan {
  readonly platform: Span;

  constructor(options: ConstructorParameters<typeof Tracer.NativeSpan>[0], span: Span) {
    super(options);
    this.platform = span;
  }

  override attribute(...[key, value]: Parameters<Tracer.Span["attribute"]>): void {
    if (Predicate.isTagged(this.status, "Ended")) {
      return;
    }

    super.attribute(key, value);

    if (Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)) {
      attempt(() => this.platform.setAttribute(key, value));
    }
  }

  override end(...[endTime, exit]: Parameters<Tracer.Span["end"]>): void {
    if (Predicate.isTagged(this.status, "Ended")) {
      return;
    }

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

const under = <A>(platform: Platform, span: Span, work: () => A): A =>
  doInside((run) => platform.withActiveSpan(span, run), work);

export const cloudflareTracing = (platform: Platform): HostTracing => ({
  tracer: Tracer.make({
    span: (options) => {
      const parent = platformOf(Option.getOrUndefined(options.parent));
      const start = () => platform.startSpan(options.name);
      const span = attempt(() => (parent === undefined ? start() : under(platform, parent, start)));

      return span === undefined
        ? new Tracer.NativeSpan(options)
        : new CloudflareSpan(options, span);
    },
    // Each step of a program runs under its own span, so what it calls becomes a child of it.
    context: (step, fiber) => {
      const span = platformOf(fiber.cache.span);
      const run = () => step["~effect/Effect/evaluate"](fiber);

      return span === undefined ? run() : under(platform, span, run);
    },
  }),
  traceId: () => platform.getActiveSpan()?.spanContext().traceId,
});
