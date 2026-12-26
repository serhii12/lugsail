// What Cloudflare adds: its own spans and ours in one tree. It runs in the real Workers runtime.
import { describe, expect, it, vi } from "vite-plus/test";

import type { Traced } from "../support/traces.ts";

type Spans = Awaited<ReturnType<Traced["spansOf"]>>;

const WAIT = { timeout: 20_000, interval: 100 };

const ACTION = "ask_around";

// The names from a span up to the request.
const pathOf = (spans: Spans, id: string | null): ReadonlyArray<string> => {
  const span = spans.find((one) => one.id === id);

  return span === undefined ? [] : [span.name, ...pathOf(spans, span.parent)];
};

// The runtime exports spans after the answer, so this waits for the request itself, the last one.
export const spansOfRequest = async (traced: Traced, requestId: string) =>
  vi.waitFor(async () => {
    const [log] = await traced.logsOf(requestId);
    const trace = log?.trace ?? "";
    const spans = await traced.spansOf(trace);

    expect(spans.map(({ name }) => name)).toEqual(expect.arrayContaining(["POST", ACTION]));

    return { spans, trace, log: log?.message ?? "" };
  }, WAIT);

const errorAfter = async (traced: Traced, text: string) => {
  const { requestId } = await traced.ask(text);
  const { spans } = await spansOfRequest(traced, requestId);

  return spans.find(({ name }) => name === ACTION)?.error;
};

export const cloudflareTracingContract = (traced: () => Traced) =>
  describe("a trace on Cloudflare", () => {
    it("has the request, the action, each statement and the outside call in one tree", async () => {
      const { requestId } = await traced().ask("hello");
      const { spans, trace, log } = await spansOfRequest(traced(), requestId);

      const statements = spans.filter(({ attributes }) => "db.query.text" in attributes);
      const call = spans.find(({ attributes }) => attributes["server.address"] === "other.test");

      expect(statements.map(({ id }) => pathOf(spans, id).slice(-2))).toEqual(
        Array.from({ length: 3 }, () => [ACTION, "POST"]),
      );
      expect(pathOf(spans, call?.id ?? null)).toEqual(["fetch", ACTION, "POST"]);
      expect(log).toMatch(new RegExp(`cf_trace_id\\W+${trace}`, "u"));
    });

    it("shows a crash as an error, and a refusal as an answer", async () => {
      expect([await errorAfter(traced(), "crash"), await errorAfter(traced(), "refuse")]).toEqual([
        "TypeError",
        null,
      ]);
    });

    it.each(["none", "no-active-span"])(
      "never breaks a request when tracing fails: %s",
      async (tracing) => {
        expect(await traced().ask("hello", tracing)).toMatchObject({ status: 200 });
      },
    );
  });
