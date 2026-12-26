import { createServer } from "node:http";

import { Schema } from "effect";

const Value = Schema.Record(Schema.String, Schema.Json);

const Attributes = Schema.Array(Schema.Struct({ key: Schema.String, value: Value }));

const Traces = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Array(
      Schema.Struct({
        resource: Schema.Struct({ attributes: Attributes }),
        scopeSpans: Schema.Array(
          Schema.Struct({
            spans: Schema.Array(
              Schema.Struct({
                traceId: Schema.String,
                spanId: Schema.String,
                parentSpanId: Schema.optionalKey(Schema.String),
                name: Schema.String,
                attributes: Attributes,
                status: Schema.Struct({ code: Schema.Number }),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
);

const decodePort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }));

// Takes traces over HTTP, as an OpenTelemetry collector does, and keeps them.
export const startCollector = async () => {
  const bodies: string[] = [];
  const paths = new Set<string | undefined>();

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];

    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      paths.add(request.url);
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const sent = () => bodies.flatMap((body) => Schema.decodeUnknownSync(Traces)(body).resourceSpans);

  return {
    endpoint: `http://127.0.0.1:${decodePort(server.address()).port}`,
    paths,
    raw: () => bodies.join("\n"),
    resources: () => sent().map(({ resource }) => resource.attributes),
    spans: () => sent().flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans)),
    stop: () => server.close(),
  };
};
