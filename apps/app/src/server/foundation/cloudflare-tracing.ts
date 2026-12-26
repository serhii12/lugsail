// Tracing on Cloudflare: puts Effect's spans in one tree with the spans that Cloudflare makes.
import { Cause, Exit, Layer, Option, Predicate, Tracer } from "effect";

import { summarizeFailure } from "./failure.ts";

// Gives the execution context of a request, or throws when there is none, as in Hono.
type RequestContext = () => Pick<ExecutionContext, "waitUntil">;

// When the platform refuses a call, the request goes on without that span.
const attempt = <A>(call: () => A): A | undefined => {
  try {
    return call();
  } catch {
    return undefined;
  }
};

const tracingOf = (context: RequestContext): Tracing | undefined =>
  // SAFETY: Hono's type names only a part of the context that Cloudflare gives.
  attempt(() => (context() as Partial<ExecutionContext>).tracing);

// Never the message of an error, which can hold what a caller sent.
const errorType = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "cancelled";
  }

  const failure = Cause.squash(cause);

  if (!(failure instanceof Error)) {
    return "_OTHER";
  }

  const { name, code } = summarizeFailure(failure);

  return code ?? name;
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
    if (Exit.isFailure(exit)) {
      if (!this.attributes.has("error.type")) {
        this.attribute("error.type", errorType(exit.cause));
      }

      attempt(() => this.platform.setStatus({ code: "error" }));
    }

    super.end(endTime, exit);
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

const tracerFor = (tracing: Tracing): Tracer.Tracer =>
  Tracer.make({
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
  });

// Sends the spans of these services, and of what runs with them, to the trace of the request.
export const withTracing = <A, E, R>(
  context: RequestContext,
  services: Layer.Layer<A, E, R>,
): Layer.Layer<A, E, R> => {
  const tracing = tracingOf(context);

  return tracing === undefined
    ? services
    : services.pipe(Layer.provideMerge(Layer.succeed(Tracer.Tracer)(tracerFor(tracing))));
};

// The ID of the request's trace at Cloudflare, or null when there is none.
export const cloudflareTraceId = (context: RequestContext): string | null =>
  attempt(() => tracingOf(context)?.getActiveSpan()?.spanContext().traceId) ?? null;
