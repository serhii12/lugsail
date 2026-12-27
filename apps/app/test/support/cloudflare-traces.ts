import { join } from "node:path";

import { bindings } from "cf/config";
import { Schema } from "effect";
import { Miniflare, type MiniflareOptions, Response as LocalResponse } from "miniflare";
import { expect, vi } from "vite-plus/test";

import { bundleWorker, MAIN } from "./cloudflare-bundle.ts";

const APP_DIR = join(import.meta.dirname, "../..");
const ENTRY = "virtual:traced";
const QUERY = "/cdn-cgi/local/explorer/api/local/observability/query";

const Attributes = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

// The columns of the two queries below, in their order.
const SpanColumns = Schema.Tuple([
  Schema.String,
  Schema.NullOr(Schema.String),
  Schema.String,
  Schema.Number,
  Schema.NullOr(Schema.String),
  Attributes,
]);

const SPANS = `SELECT span_id, parent_id, name, duration_ms, error, json(attributes)
  FROM spans WHERE trace_id = ? ORDER BY start_ms`;

const LOGS = "SELECT trace_id, message FROM logs WHERE message LIKE ?";

const rowsOf = <S extends Schema.ConstraintDecoder<unknown>>(row: S) =>
  Schema.decodeUnknownSync(Schema.Struct({ result: Schema.Struct({ rows: Schema.Array(row) }) }));

const spanRows = rowsOf(SpanColumns);
const logRows = rowsOf(Schema.Tuple([Schema.String, Schema.String]));

const importOf = (path: string) => JSON.stringify(join(APP_DIR, path));

const bundle = (composition: string) =>
  bundleWorker(
    ENTRY,
    [
      {
        name: "traced-entry",
        resolveId: (source) => (source === ENTRY ? ENTRY : null),
        load: (source) =>
          source === ENTRY
            ? `import { liveServices } from ${importOf(composition)};
               import { tracedWorker } from ${importOf("test/support/cloudflare-traced-worker.ts")};
               export default tracedWorker(liveServices);`
            : null,
      },
    ],
    // The tracing tests read spans and no answer of the readiness check, so any name does.
    "0001_init.sql",
  );

type Binding = NonNullable<MiniflareOptions["workers"][number]["config"]["env"]>[string];

// `composition` is the file that joins an adapter to the app, and `database` its binding.
export const startTraced = async (composition: string, database: Binding) => {
  const modules = await bundle(composition);

  const miniflare = new Miniflare({
    unsafeLocalExplorer: true,
    unsafeObservability: true,
    workers: [
      {
        config: {
          name: "traced",
          compatibilityDate: "2026-12-17",
          compatibilityFlags: ["nodejs_compat"],
          manifest: { mainModule: MAIN, modulesRoot: "/", modules },
          env: {
            DB: database,
            API_LIMITER: bindings.rateLimit({
              namespace: "1",
              simple: { limit: 1_000, period: 60 },
            }),
            VERSION: bindings.versionMetadata(),
          },
        },
        dev: { outboundService: { type: "fetcher", handler: () => new LocalResponse("ok") } },
      },
    ],
  });

  const origin = await miniflare.ready;

  const query = async (sql: string, param: string) => {
    const response = await fetch(new URL(QUERY, origin), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sql, params: [param] }),
    });

    return response.json();
  };

  return {
    miniflare,
    ask: async (text: string) => {
      const browserTrace = crypto.randomUUID().replaceAll("-", "");

      const response = await fetch(new URL("/api/public/ask", origin), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          traceparent: `00-${browserTrace}-${browserTrace.slice(16)}-01`,
        },
        body: JSON.stringify({ text }),
      });

      return { requestId: response.headers.get("x-request-id") ?? "", browserTrace };
    },
    // The log lines that hold this text, each with the trace that the runtime put it in.
    logsOf: async (text: string) =>
      logRows(await query(LOGS, `%${text}%`)).result.rows.map(([trace, message]) => ({
        trace,
        message,
      })),
    spansOf: async (trace: string) =>
      spanRows(await query(SPANS, trace)).result.rows.map(
        ([id, parent, name, duration, error, attributes]) => ({
          id,
          parent,
          name,
          duration,
          error,
          attributes,
        }),
      ),
  };
};

export type Traced = Awaited<ReturnType<typeof startTraced>>;

const WAIT = { timeout: 20_000, interval: 100 };

// The runtime exports spans after the answer, so this waits for the request itself, the last one.
export const spansOfRequest = async (traced: Traced, requestId: string) =>
  vi.waitFor(async () => {
    const [log] = await traced.logsOf(requestId);
    const trace = log?.trace ?? "";
    const spans = await traced.spansOf(trace);

    expect(spans.map(({ name }) => name)).toEqual(expect.arrayContaining(["POST", "ask_around"]));

    return { spans, trace, log: log?.message ?? "" };
  }, WAIT);
