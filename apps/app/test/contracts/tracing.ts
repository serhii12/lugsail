// What holds on every host: the spans that the app itself makes, before a host sends them on.
import { inspect } from "node:util";

import { Exit, Option, Tracer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { ServicesFactory } from "../../src/server/app/services.ts";
import { testEnv } from "../support/server.ts";
import { tracedApp } from "../support/traced-app.ts";

const record = () => {
  const spans: Tracer.NativeSpan[] = [];

  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);

      spans.push(span);

      return span;
    },
  });

  return { spans, tracing: { tracer, addTraceId: () => undefined } };
};

const hasFailed = ({ status }: Tracer.NativeSpan): boolean =>
  "exit" in status && Exit.isFailure(status.exit);

const start = (services: ServicesFactory) => {
  const { spans, tracing } = record();

  const app = tracedApp({
    services,
    tracing,
    callOut: () => Promise.resolve(),
  });

  const ask = (text: string, key: string) =>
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

export interface TracedDatabase {
  readonly services: ServicesFactory;
  // Makes every new claim of a key fail, with the key in the error.
  readonly refuseClaims: () => Promise<void>;
}

// `database` is read late, because a real database is opened in beforeAll.
export const tracingContract = (database: () => TracedDatabase) =>
  describe("the spans of a request", () => {
    it("name the action, its door and its outcome, over the steps in the database", async () => {
      const { spans, ask } = start(database().services);

      await ask("hello", crypto.randomUUID());
      await ask("refuse", crypto.randomUUID());
      await ask("crash", crypto.randomUUID());

      const runs = spans.filter(({ name }) => name === "ask_around");
      const door = { "action.name": "ask_around", "action.door": "http" };

      expect(runs.map((run) => [Object.fromEntries(run.attributes), hasFailed(run)])).toEqual([
        [{ ...door, "action.outcome": "ok" }, false],
        [{ ...door, "action.outcome": "not-today" }, false],
        [{ ...door, "error.type": "TypeError" }, true],
      ]);

      const claims = spans.filter(({ name }) => name.endsWith("idempotency_keys.claim"));

      expect(claims.map(({ parent }) => Option.getOrNull(parent))).toEqual(runs);
    });

    it("carry nothing that a caller sent, also when a statement fails", async () => {
      const { spans, ask } = start(database().services);
      const mark = crypto.randomUUID();
      const key = crypto.randomUUID();

      const answers = [
        await ask(`hello ana@example.com ${mark}`, key),
        await ask(`crash ana@example.com ${mark}`, crypto.randomUUID()),
      ];

      await database().refuseClaims();

      const refusedKey = crypto.randomUUID();

      answers.push(await ask(`hello ${mark}`, refusedKey));

      expect(answers.map(({ status }) => status)).toEqual([200, 500, 500]);

      const claim = spans.findLast(({ name }) => name.endsWith("idempotency_keys.claim"));

      expect(claim?.attributes.get("error.type")).toEqual(expect.any(String));

      const seen = inspect(
        spans.map(({ name, attributes, status, events }) => ({ name, attributes, status, events })),
        { depth: 20, maxStringLength: null, maxArrayLength: null },
      );

      expect(
        [mark, key, refusedKey, "ana@example.com"].filter((sent) => seen.includes(sent)),
      ).toEqual([]);
    });
  });
