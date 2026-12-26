import { Effect, Exit, Tracer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";

type Platform = Parameters<typeof cloudflareTracing>[0];

const platformWith = (withActiveSpan: Platform["withActiveSpan"]) => {
  const calls: string[] = [];

  const span = {
    setAttribute: (key: string) => void calls.push(key),
    setStatus: ({ code }: TracingSpanStatus) => void calls.push(code),
    end: () => void calls.push("end"),
    spanContext: () => ({ traceId: "of-the-platform" }),
  };

  const platform = { startSpan: () => span, getActiveSpan: () => span, withActiveSpan };

  return { calls, tracer: cloudflareTracing(platform).tracer };
};

const refuse = (): never => {
  throw new Error("The platform refuses");
};

const PLATFORMS: ReadonlyArray<readonly [string, Platform["withActiveSpan"]]> = [
  ["throws before the work", refuse],
  [
    "throws after the work",
    (_span, work) => {
      work();

      return refuse();
    },
  ],
  // The parsed value has no type, because the types rule these two out.
  ["drops the work", () => JSON.parse("null")],
  [
    "does the work late",
    (_span, work) => {
      queueMicrotask(() => void work());

      return JSON.parse("null");
    },
  ],
];

describe("Cloudflare's tracing", () => {
  it.each(PLATFORMS)("does the work one time when the platform %s", async (_case, active) => {
    let runs = 0;

    const work = Effect.sync(() => {
      runs += 1;

      return "done";
    }).pipe(
      Effect.withSpan("child"),
      Effect.withSpan("parent"),
      Effect.provideService(Tracer.Tracer, platformWith(active).tracer),
    );

    const result = await Effect.runPromise(work);

    await Promise.resolve();

    expect({ result, runs }).toEqual({ result: "done", runs: 1 });
  });

  it("leaves a span alone after its end", async () => {
    const { calls, tracer } = platformWith((_span, work) => work());

    const span = await Effect.runPromise(
      Effect.makeSpan("work").pipe(Effect.provideService(Tracer.Tracer, tracer)),
    );

    span.attribute("before", 1);
    span.end(1n, Exit.void);
    span.attribute("after", 1);
    span.end(2n, Exit.die("late"));

    expect(calls).toEqual(["before", "end"]);
  });
});
