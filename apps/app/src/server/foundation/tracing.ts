// What a host must offer so that a request can be followed, and what a span may never carry.
import { Cause, Exit, type Fiber, Layer, Option, Tracer } from "effect";

import { classifyFailure } from "./failure.ts";
import { attempt, doInside } from "./guard.ts";

// One adapter for each host. When a member throws, the request goes on without that part of its trace.
export interface HostTracing {
  // Receives every span of the app, through tracingLayer.
  readonly tracer: Tracer.Tracer;
  // The ID that the host gave to the trace of the current request.
  readonly traceId: () => string | undefined;
}

type SpanOptions = Parameters<Tracer.Tracer["span"]>[0];

class SpanFailure extends Error {
  constructor(type: string) {
    super();
    this.name = type;
  }
}

const errorType = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "cancelled";
  }

  const failure = Cause.squash(cause);

  if (!(failure instanceof Error)) {
    return "_OTHER";
  }

  const { name, code } = classifyFailure(failure);

  return code ?? name;
};

// The app holds this span, and the host holds its own. Error messages and log lines can hold what a
// caller sent, and an exporter would send them on, so neither reaches the host.
class GuardedSpan extends Tracer.NativeSpan {
  readonly host: Tracer.Span | undefined;

  constructor(options: SpanOptions, host: Tracer.Span | undefined) {
    super({ ...options, sampled: attempt(() => host?.sampled) ?? options.sampled });
    this.host = host;
  }

  override get traceId(): string {
    return attempt(() => this.host?.traceId) ?? super.traceId;
  }

  override get spanId(): string {
    return attempt(() => this.host?.spanId) ?? super.spanId;
  }

  override attribute(...[key, value]: Parameters<Tracer.Span["attribute"]>): void {
    super.attribute(key, value);
    attempt(() => this.host?.attribute(key, value));
  }

  override event(): void {
    // Nothing: see above.
  }

  override addLinks(links: ReadonlyArray<Tracer.SpanLink>): void {
    super.addLinks(links);
    attempt(() => this.host?.addLinks(links.map(linkOfHost)));
  }

  override end(...[endTime, exit]: Parameters<Tracer.Span["end"]>): void {
    if (Exit.isSuccess(exit)) {
      super.end(endTime, Exit.void);
      attempt(() => this.host?.end(endTime, Exit.void));

      return;
    }

    const type = attempt(() => errorType(exit.cause)) ?? "_OTHER";
    const failed = Exit.fail(new SpanFailure(type));

    if (!this.attributes.has("error.type")) {
      this.attribute("error.type", type);
    }

    super.end(endTime, failed);
    attempt(() => this.host?.end(endTime, failed));
  }
}

const spanOfHost = (span: Tracer.AnySpan): Tracer.AnySpan =>
  span instanceof GuardedSpan ? (span.host ?? span) : span;

const linkOfHost = ({ span, attributes }: Tracer.SpanLink): Tracer.SpanLink => ({
  span: spanOfHost(span),
  attributes,
});

// The host finds its own span on the fiber. The program keeps the real fiber.
const fiberOfHost = (fiber: Fiber.Fiber<unknown, unknown>): typeof fiber => {
  const { cache } = fiber;

  return cache.span instanceof GuardedSpan
    ? Object.create(fiber, { cache: { value: { ...cache, span: spanOfHost(cache.span) } } })
    : fiber;
};

// Sends the spans of a program to the host.
export const tracingLayer = ({ tracer }: HostTracing): Layer.Layer<never> =>
  Layer.succeed(Tracer.Tracer)(
    Tracer.make({
      span: (options) =>
        new GuardedSpan(
          options,
          attempt(() =>
            tracer.span({
              ...options,
              parent: Option.map(options.parent, spanOfHost),
              links: options.links.map(linkOfHost),
            }),
          ),
        ),
      context: (step, fiber) =>
        doInside(
          (work) => tracer.context?.({ "~effect/Effect/evaluate": work }, fiberOfHost(fiber)),
          () => step["~effect/Effect/evaluate"](fiber),
        ),
    }),
  );
