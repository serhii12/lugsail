// Tracing on a server of your own: sends Effect's spans to an OpenTelemetry collector over HTTP, one
// trace for each request.
import { AsyncLocalStorage } from "node:async_hooks";

import { Context, Exit, Layer, ManagedRuntime, Option, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import { OtlpSerialization, OtlpTracer } from "effect/observability";

import type { HostTracing } from "./tracing.ts";

export interface OwnServerTracing extends HostTracing {
  // Answers one request inside a trace of its own. The method is all that the trace keeps of it.
  readonly inRequest: (method: string, answer: () => Promise<Response>) => Promise<Response>;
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
  const requests = new AsyncLocalStorage<Tracer.Span>();

  const startRequest = (method: string): Tracer.Span =>
    sender.span({
      name: method,
      parent: Option.none(),
      annotations: Context.empty(),
      links: [],
      startTime: now(),
      kind: "server",
      root: true,
      sampled: true,
    });

  return {
    tracer: Tracer.make({
      span: (options) => {
        const request = requests.getStore();

        return sender.span(
          request !== undefined && Option.isNone(options.parent)
            ? { ...options, parent: Option.some(request), root: false }
            : options,
        );
      },
    }),

    traceId: () => requests.getStore()?.traceId,

    inRequest: async (method, answer) => {
      const request = startRequest(method);

      request.attribute("http.request.method", method);

      const end = (status: number): void => {
        request.attribute("http.response.status_code", status);
        request.end(now(), status >= 500 ? Exit.fail(new ServerError()) : Exit.void);
      };

      try {
        const response = await requests.run(request, answer);

        end(response.status);

        return response;
      } catch (error) {
        end(500);
        throw error;
      }
    },

    close: () => exporter.dispose(),
  };
};
