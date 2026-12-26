import { describe, expect, it } from "vite-plus/test";

import { spansOfRequest, type Traced } from "../support/cloudflare-traces.ts";

type Spans = Awaited<ReturnType<Traced["spansOf"]>>;

const ACTION = "ask_around";

// The names from a span up to the request.
const pathOf = (spans: Spans, id: string | null): ReadonlyArray<string> => {
  const span = spans.find((one) => one.id === id);

  return span === undefined ? [] : [span.name, ...pathOf(spans, span.parent)];
};

const actionAfter = async (traced: Traced, text: string) => {
  const { requestId } = await traced.ask(text);
  const { spans } = await spansOfRequest(traced, requestId);

  return spans.find(({ name }) => name === ACTION);
};

export const cloudflareTracingContract = (traced: () => Traced) =>
  describe("a trace on Cloudflare", () => {
    it("has the request, the action, each statement and the outside call in one tree", async () => {
      const { requestId, browserTrace } = await traced().ask("hello");
      const { spans, trace, log } = await spansOfRequest(traced(), requestId);

      const statements = spans.filter(({ attributes }) => "db.query.text" in attributes);
      const call = spans.find(({ attributes }) => attributes["server.address"] === "other.test");

      // The claim and the answer of the key, and what the probe asks.
      expect(statements.length).toBeGreaterThanOrEqual(3);
      expect(statements.map(({ id }) => pathOf(spans, id).slice(-2))).toEqual(
        statements.map(() => [ACTION, "POST"]),
      );
      expect(pathOf(spans, call?.id ?? null)).toEqual(["fetch", ACTION, "POST"]);
      expect(log).toMatch(new RegExp(`\\btrace_id\\W+${browserTrace}`, "u"));
      expect(log).toMatch(new RegExp(`host_trace_id\\W+${trace}`, "u"));
    });

    it("shows a crash as an error, and a refusal as an answer", async () => {
      const crash = await actionAfter(traced(), "crash");
      const refusal = await actionAfter(traced(), "refuse");

      expect([crash?.error, refusal?.error]).toEqual(["TypeError", null]);
      expect(crash?.attributes).toMatchObject({ "error.type": "TypeError" });
      expect(refusal?.attributes).toMatchObject({ "action.outcome": "not-today" });
      expect(refusal?.attributes).not.toHaveProperty(["error.type"]);
    });
  });
