import { Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import { servicesOn } from "../../database/postgres/composition.ts";
import { ownServerTracing } from "../../src/server/foundation/own-server-tracing.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { startCollector } from "../support/own-server-collector.ts";
import { openTracedPostgres } from "../support/postgres-traced.ts";
import { testEnv } from "../support/server.ts";
import { tracedApp } from "../support/traced-app.ts";

let database: Awaited<ReturnType<typeof openTracedPostgres>>;
let pool: ManagedRuntime.ManagedRuntime<Layer.Success<ReturnType<typeof servicesOn>>, never>;

beforeAll(async () => {
  database = await openTracedPostgres();
  // One connection for all requests, so each one wakes the next.
  pool = ManagedRuntime.make(servicesOn(postgresClient(database.app)));
});

afterAll(async () => {
  await pool.dispose();
  await database.dispose();
});

const start = async (endpoint: string) => {
  const tracing = await ownServerTracing({ endpoint, service: "harbor", version: "abc" });

  const app = tracedApp({
    services: () => Layer.effectContext(pool.contextEffect),
    tracing,
    callOut: () => Promise.resolve(),
  });

  const ask = (text: string, key: string = crypto.randomUUID()) =>
    tracing.inRequest("POST", async () =>
      app.request(
        "/api/public/ask",
        {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": key },
          body: JSON.stringify({ text }),
        },
        testEnv(),
      ),
    );

  return { ask, close: tracing.close };
};

const isStatement = ({ attributes }: { attributes: ReadonlyArray<{ key: string }> }): boolean =>
  attributes.some(({ key }) => key === "db.query.text");

const listen = () => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));

  return () => {
    vi.restoreAllMocks();

    return lines.flatMap((line) => (line.startsWith("{") ? [JSON.parse(line)] : []));
  };
};

it("sends one tree for each request, with each statement under its action", async () => {
  const collector = await startCollector();
  const { ask, close } = await start(collector.endpoint);
  const heard = listen();

  await ask("hello");
  await close();
  collector.stop();

  const [event] = heard();
  const spans = collector.spans();

  const pathOf = (id: string | undefined): ReadonlyArray<string> => {
    const span = spans.find(({ spanId }) => spanId === id);

    return span === undefined ? [] : [...pathOf(span.parentSpanId), span.name];
  };

  const statements = spans.filter(isStatement).map(({ spanId }) => pathOf(spanId).slice(0, 2));

  expect(statements.length).toBeGreaterThanOrEqual(3);
  expect(new Set(statements.map(String))).toEqual(new Set(["POST,ask_around"]));
  expect(new Set(spans.map(({ traceId }) => traceId))).toEqual(new Set([event.host_trace_id]));
  expect(collector.paths).toEqual(new Set(["/v1/traces"]));
  expect(collector.resources()[0]).toContainEqual({
    key: "service.name",
    value: { stringValue: "harbor" },
  });
});

it("keeps requests apart that share one connection", async () => {
  const collector = await startCollector();
  const { ask, close } = await start(collector.endpoint);
  const heard = listen();

  await Promise.all(Array.from({ length: 5 }, () => ask("hello")));
  await close();
  collector.stop();
  heard();

  const trees = Map.groupBy(collector.spans(), ({ traceId }) => traceId);
  const counts = [...trees.values()].map((tree) => tree.filter(isStatement).length);

  expect(counts).toHaveLength(5);
  // Each request runs the same statements, so one that lost a statement has given it to another.
  expect(new Set(counts).size).toBe(1);
  expect(counts[0]).toBeGreaterThanOrEqual(3);
});

it("marks a crash as an error, and sends nothing that a caller sent", async () => {
  const collector = await startCollector();
  const { ask, close } = await start(collector.endpoint);
  const heard = listen();
  const [mark, key] = [crypto.randomUUID(), crypto.randomUUID()];
  const { status } = await ask(`crash ana@example.com ${mark}`, key);

  await close();
  collector.stop();
  heard();

  const failed = collector.spans().filter(({ status: { code } }) => code === 2);

  expect(status).toBe(500);
  expect(failed.map(({ name }) => name).toSorted()).toEqual(["POST", "ask_around"]);
  expect([mark, key, "ana@example.com"].filter((sent) => collector.raw().includes(sent))).toEqual(
    [],
  );
});

it("gives the same answer when no collector listens", async () => {
  const { ask, close } = await start("http://127.0.0.1:1");
  const heard = listen();
  const { status } = await ask("hello");

  await close();
  heard();
  expect(status).toBe(200);
}, 20_000);
