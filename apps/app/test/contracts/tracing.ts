// The spans that the app makes with Effect's tracer, before any host sends them on.
import { Exit, Layer, Option, Tracer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { ServicesFactory } from "../../src/server/app/services.ts";
import { testEnv } from "../support/server.ts";
import { tracedApp } from "../support/traced-app.ts";

const hasFailed = ({ status }: Tracer.NativeSpan): boolean =>
  "exit" in status && Exit.isFailure(status.exit);

const start = (services: ServicesFactory) => {
  const spans: Tracer.NativeSpan[] = [];

  const recorder = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);

      spans.push(span);

      return span;
    },
  });

  const app = tracedApp({
    services: (env) =>
      services(env).pipe(Layer.provideMerge(Layer.succeed(Tracer.Tracer)(recorder))),
    callOut: () => Promise.resolve(),
  });

  const ask = (text: string, key: string = crypto.randomUUID()) =>
    app.request(
      "/api/public/ask",
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ text }),
      },
      testEnv(),
    );

  return { spans, ask };
};

// `services` is read late, because a real database is opened in beforeAll.
export const tracingContract = (services: () => ServicesFactory) =>
  describe("the spans of a request", () => {
    it("name the action, its door and its outcome, over the steps in the database", async () => {
      const { spans, ask } = start(services());

      await ask("hello");
      await ask("refuse");
      await ask("crash");

      const runs = spans.filter(({ name }) => name === "ask_around");
      const door = { "action.name": "ask_around", "action.door": "http" };

      expect(runs.map((run) => [Object.fromEntries(run.attributes), hasFailed(run)])).toEqual([
        [{ ...door, "action.outcome": "ok" }, false],
        [{ ...door, "action.outcome": "not-today" }, false],
        [door, true],
      ]);

      const claims = spans.filter(({ name }) => name.endsWith("idempotency_keys.claim"));

      expect(claims.map(({ parent }) => Option.getOrNull(parent))).toEqual(runs);
    });

    it("carry nothing that a caller sent in a name or an attribute", async () => {
      const { spans, ask } = start(services());
      const key = crypto.randomUUID();

      expect((await ask("hello ana@example.com", key)).status).toBe(200);

      const seen = JSON.stringify(spans.map(({ name, attributes }) => [name, [...attributes]]));

      expect(seen).toContain("idempotency_keys.complete");
      expect(["ana@example.com", key].filter((sent) => seen.includes(sent))).toEqual([]);
    });
  });
