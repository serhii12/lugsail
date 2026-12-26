// What Cloudflare adds: its own spans and ours in one tree. It runs in the real Workers runtime.
import { describe, expect, it } from "vite-plus/test";

import { spansOfRequest, type Traced } from "../support/traces.ts";

type Spans = Awaited<ReturnType<Traced["spansOf"]>>;

const ACTION = "ask_around";

// The names from a span up to the request.
const pathOf = (spans: Spans, id: string | null): ReadonlyArray<string> => {
  const span = spans.find((one) => one.id === id);

  return span === undefined ? [] : [span.name, ...pathOf(spans, span.parent)];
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

    it("shows a crash as an error with no message, and a refusal as an answer", async () => {
      const key = crypto.randomUUID();
      const crash = await traced().ask("crash ana@example.com", { key });
      const refusal = await traced().ask("refuse");
      const crashed = await spansOfRequest(traced(), crash.requestId);
      const refused = await spansOfRequest(traced(), refusal.requestId);

      const errors = [crashed, refused].map(
        ({ spans }) => spans.find(({ name }) => name === ACTION)?.error,
      );

      expect(errors).toEqual(["TypeError", null]);

      const seen = JSON.stringify(crashed.spans);

      expect(["ana@example.com", key].filter((sent) => seen.includes(sent))).toEqual([]);
    });

    it.each(["none", "no-active-span"])(
      "never breaks a request when tracing fails: %s",
      async (tracing) => {
        expect(await traced().ask("hello", { tracing })).toMatchObject({ status: 200 });
      },
    );
  });
