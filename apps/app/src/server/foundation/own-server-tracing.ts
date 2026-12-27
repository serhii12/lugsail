// Tracing on a server of your own: sends Effect's spans to an OpenTelemetry collector over HTTP, one
// trace for each request and for each run of the jobs.
import { AsyncLocalStorage } from "node:async_hooks";

import { Context, Exit, Layer, ManagedRuntime, Option, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import { OtlpSerialization, OtlpTracer } from "effect/observability";

import type { HostTracing } from "./tracing.ts";

export interface OwnServerTracing extends HostTracing {
  // Answers one request inside a trace of its own. The method is all that the trace keeps of it.
  readonly inRequest: (method: string, answer: () => Promise<Response>) => Promise<Response>;
  // The same for work that no request asked for.
  readonly inWork: (name: string, work: () => Promise<void>) => Promise<void>;
  // Sends what is left, for at most 3 seconds.
  readonly close: () => Promise<void>;
}

interface Collector {
  // Its base address, such as http://collector:4318.
  readonly endpoint: string;
  readonly service: string;
  readonly version: string;
}

class ServerError extends Error {
  override readonly name = "ServerError";
}

const now = (): bigint =>
  BigInt(Math.round((performance.timeOrigin + performance.now()) * 1_000_000));

// Starts a trace.
const startRoot = (sender: Tracer.Tracer, name: string, kind: Tracer.SpanKind): Tracer.Span =>
  sender.span({
    name,
    parent: Option.none(),
    annotations: Context.empty(),
    links: [],
    startTime: now(),
    kind,
    root: true,
    sampled: true,
  });

export const ownServerTracing = async ({
  endpoint,
  service,
  version,
}: Collector): Promise<OwnServerTracing> => {
  const exporter = ManagedRuntime.make(
    OtlpTracer.layer({
      url: `${endpoint.replace(/\/$/u, "")}/v1/traces`,
      resource: { serviceName: service, serviceVersion: version },
    }).pipe(Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer])),
  );

  const sender = Context.get(await exporter.context(), Tracer.Tracer);
  const roots = new AsyncLocalStorage<Tracer.Span>();

  return {
    tracer: Tracer.make({
      span: (options) => {
        const root = roots.getStore();

        return sender.span(
          root !== undefined && Option.isNone(options.parent)
            ? { ...options, parent: Option.some(root), root: false }
            : options,
        );
      },
    }),

    traceId: () => roots.getStore()?.traceId,

    inRequest: async (method, answer) => {
      const request = startRoot(sender, method, "server");

      request.attribute("http.request.method", method);

      const end = (status: number): void => {
        request.attribute("http.response.status_code", status);
        request.end(now(), status >= 500 ? Exit.fail(new ServerError()) : Exit.void);
      };

      try {
        const response = await roots.run(request, answer);

        end(response.status);

        return response;
      } catch (error) {
        end(500);
        throw error;
      }
    },

    inWork: async (name, work) => {
      const root = startRoot(sender, name, "internal");

      try {
        await roots.run(root, work);
      } finally {
        root.end(now(), Exit.void);
      }
    },

    close: () => exporter.dispose(),
  };
};
