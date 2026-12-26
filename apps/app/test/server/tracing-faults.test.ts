import { Effect, Exit, type Fiber, Option, Tracer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { doInside } from "../../src/server/foundation/guard.ts";
import { type HostTracing, tracingLayer } from "../../src/server/foundation/tracing.ts";
import { memoryServices, testEnv } from "../support/server.ts";
import { tracedApp } from "../support/traced-app.ts";

const FAULTS = [
  "span",
  "before a step",
  "after a step",
  "attribute",
  "end",
  "trace ID",
  "frozen span",
] as const;

type Fault = (typeof FAULTS)[number] | "event" | "addLinks";

type SpanOptions = Parameters<Tracer.Tracer["span"]>[0];

// A class with private state, so a call that loses `this` fails too.
class Host implements HostTracing {
  readonly spans: Tracer.NativeSpan[] = [];
  readonly active = new Set<Tracer.AnySpan | undefined>();
  readonly tracer: Tracer.Tracer;
  readonly #fault: Fault | undefined;

  constructor(fault?: Fault) {
    this.#fault = fault;
    this.tracer = new HostTracer(this);
  }

  readonly traceId = (): string => {
    this.refuse("trace ID");

    return "of-the-host";
  };

  refuse(fault: Fault): void {
    if (this.#fault === fault) {
      throw new Error(`The host refuses: ${fault}`);
    }
  }

  give(span: Tracer.NativeSpan): Tracer.NativeSpan {
    this.spans.push(span);

    return this.#fault === "frozen span" ? Object.freeze(span) : span;
  }
}

class HostTracer implements Tracer.Tracer {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  span(options: SpanOptions): Tracer.Span {
    this.#host.refuse("span");

    return this.#host.give(new HostSpan(options, this.#host));
  }

  context<X>(step: Tracer.EffectPrimitive<X>, fiber: Fiber.Fiber<unknown, unknown>): X {
    this.#host.refuse("before a step");
    this.#host.active.add(fiber.cache.span);

    const result = step["~effect/Effect/evaluate"](fiber);

    this.#host.refuse("after a step");

    return result;
  }
}

class HostSpan extends Tracer.NativeSpan {
  readonly #host: Host;

  constructor(options: SpanOptions, host: Host) {
    super(options);
    this.#host = host;
  }

  override attribute(...args: Parameters<Tracer.Span["attribute"]>): void {
    this.#host.refuse("attribute");
    super.attribute(...args);
  }

  override event(...args: Parameters<Tracer.Span["event"]>): void {
    this.#host.refuse("event");
    super.event(...args);
  }

  override addLinks(...args: Parameters<Tracer.Span["addLinks"]>): void {
    this.#host.refuse("addLinks");
    super.addLinks(...args);
  }

  override end(...args: Parameters<Tracer.Span["end"]>): void {
    this.#host.refuse("end");
    super.end(...args);
  }
}

const linked = Effect.gen(function* () {
  const cause = yield* Effect.makeSpan("cause");

  const work = Effect.map(Effect.currentSpan, (span) => {
    span.event("a line", 1n);
    span.addLinks([{ span: cause, attributes: {} }]);

    return "done";
  });

  return yield* work.pipe(
    Effect.orDie,
    Effect.withSpan("work", { links: [{ span: cause, attributes: {} }] }),
  );
});

describe("a host that fails", () => {
  it.each(FAULTS)("never breaks a request: %s", async (fault) => {
    let calls = 0;

    const app = tracedApp({
      services: memoryServices(),
      tracing: new Host(fault),
      callOut: () => {
        calls += 1;

        return Promise.resolve();
      },
    });

    const { status } = await app.request(
      "/api/public/ask",
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ text: "hello" }),
      },
      testEnv(),
    );

    expect({ status, calls }).toEqual({ status: 200, calls: 1 });
  });

  it.each(["event", "addLinks"] as const)("never breaks a program: %s", async (fault) => {
    const program = linked.pipe(Effect.provide(tracingLayer(new Host(fault))));

    expect(await Effect.runPromise(program)).toBe("done");
  });

  it("never turns a failure that the program handles into a crash", async () => {
    const program = Effect.fail(new TypeError("no")).pipe(
      Effect.withSpan("work"),
      Effect.catch(() => Effect.succeed("recovered")),
      Effect.provide(tracingLayer(new Host("end"))),
    );

    expect(await Effect.runPromise(program)).toBe("recovered");
  });

  it("gets nothing from work that it does too late, and the caller still gets the error", () => {
    const failure = new Error("The work fails");
    let runs = 0;
    let late: (() => void) | undefined;

    const work = () => {
      runs += 1;
      throw failure;
    };

    const wrap = (run: () => void) => {
      late = run;
    };

    expect(() => {
      doInside(wrap, work);
    }).toThrow(failure);
    expect(late).not.toThrow();
    expect(runs).toBe(1);
  });
});

describe("a host that works", () => {
  it("meets only its own spans, as parent, as link and as the active one", async () => {
    const host = new Host();
    const program = Effect.withSpan(linked, "root").pipe(Effect.provide(tracingLayer(host)));

    await Effect.runPromise(program);

    const [root, cause, work] = host.spans;

    expect(host.spans.map(({ name }) => name)).toEqual(["root", "cause", "work"]);
    expect(Option.getOrNull(work?.parent ?? Option.none())).toBe(root);
    expect(work?.links.map(({ span }) => span === cause)).toEqual([true, true]);
    expect(work?.events).toEqual([]);
    expect([...host.active].filter((span) => span !== undefined)).toEqual([root, work]);
  });

  it("names a failure without reading its stack", async () => {
    const host = new Host();

    const failure = Object.defineProperty(new TypeError("no"), "stack", {
      get: () => {
        throw new Error("The stack refuses");
      },
    });

    const program = Effect.fail(failure).pipe(
      Effect.withSpan("work"),
      Effect.catch(() => Effect.succeed("recovered")),
      Effect.provide(tracingLayer(host)),
    );

    expect(await Effect.runPromise(program)).toBe("recovered");
    expect(host.spans[0]?.attributes.get("error.type")).toBe("TypeError");
  });
});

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
