// What a host must offer so that a request can be followed, and what a span may never carry.
import { Cause, Exit, Layer, Tracer } from "effect";

import { summarizeFailure } from "./failure.ts";
import type { WideEvent } from "./telemetry.ts";

// One adapter for each host.
export interface HostTracing {
  // Receives every span of the app. It must never throw: a request does not depend on its trace.
  readonly tracer: Tracer.Tracer;
  // Writes the ID that the host gave to the trace of the current request on its log line.
  readonly addTraceId: (event: WideEvent) => void;
}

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

  const { name, code } = summarizeFailure(failure);

  return code ?? name;
};

// Error messages and log lines can hold what a caller sent, and an exporter would send them on.
const withoutMessages = (span: Tracer.Span): Tracer.Span => {
  const end = span.end.bind(span);

  span.event = () => undefined;
  span.end = (endTime, exit) => {
    if (Exit.isSuccess(exit)) {
      end(endTime, Exit.void);

      return;
    }

    const type = errorType(exit.cause);

    if (!span.attributes.has("error.type")) {
      span.attribute("error.type", type);
    }

    end(endTime, Exit.fail(new SpanFailure(type)));
  };

  return span;
};

// Sends the spans of a program to the host.
export const tracingLayer = ({ tracer }: HostTracing): Layer.Layer<never> =>
  Layer.succeed(Tracer.Tracer)(
    Tracer.make({
      span: (options) => withoutMessages(tracer.span(options)),
      context: tracer.context,
    }),
  );
