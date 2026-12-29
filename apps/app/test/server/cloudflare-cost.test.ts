import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { observabilityWith } from "../../cloudflare.config.ts";
import { matcherOf } from "../../hosting/addresses.ts";
import { withAssetCache } from "../../hosting/cloudflare/asset-cache-plugin.ts";
import { settingNotes, settingProblems } from "../../hosting/cloudflare/deploy-rules.ts";
import { TELEMETRY_EXPORT } from "../../settings.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const problemsOf = (
  observability: NonNullable<Parameters<typeof settingProblems>[0]["observability"]>,
) =>
  settingProblems({ ...worker, observability }).filter((problem) =>
    problem.includes("headSamplingRate"),
  );

const rateProblems = (rate: number) => problemsOf(observabilityWith(TELEMETRY_EXPORT, rate));

describe("what the Worker may cost by default", () => {
  it("keeps every log and issue", () => {
    const { logs, issues } = worker.observability;

    expect(logs).toMatchObject({ enabled: true, invocationLogs: true });
    expect(logs).not.toHaveProperty("headSamplingRate");
    expect(issues).toEqual({ enabled: true });
  });

  // only: template
  it("keeps one trace of ten at most", () => {
    expect(worker.observability.traces.headSamplingRate).toBeLessThanOrEqual(0.1);
  });
  // end

  it("has a limit on the CPU time of a run, and on the calls of a visitor", () => {
    expect(worker.limits.cpuMs).toBeLessThanOrEqual(30_000);
    expect(worker.env).toMatchObject({
      API_LIMITER: { type: "rate-limit" },
      IP_LIMITER: { type: "rate-limit" },
      AUTH_LIMITER: { type: "rate-limit" },
    });
  });
});

describe("the files of the build", () => {
  it.each(["production", "e2e"])("never start the Worker in the %s mode", (mode) => {
    const { runWorkerFirst } = cloudflareConfig({ mode, isPreview: false }).worker.assets;
    const startsWorker = matcherOf(runWorkerFirst);

    expect(startsWorker("/assets/index-abcd1234.js")).toBe(false);
    expect(startsWorker("/api/v1/me")).toBe(true);
  });

  it("have a cache rule each, up to the 100 rules that Cloudflare reads", () => {
    const files = Array.from({ length: 150 }, (_, index) => `assets/x-${10_000_000 + index}.js`);
    const text = withAssetCache("/*\n  X-A: b\n", ["assets/plain.js", "index.html", ...files]);
    const rules = text.split("\n").filter((line) => line.startsWith("/"));

    expect(rules).toEqual(["/*", ...files.slice(0, 99).map((name) => `/${name}`)]);
  });
});

describe("the share of requests with a trace", () => {
  it.each([-0.1, 1.1, 10, Number.NaN, Number.POSITIVE_INFINITY])("may not be %s", (rate) => {
    expect(rateProblems(rate)).toEqual([
      "The production setting observability.traces.headSamplingRate must be a number from 0 to 1.",
    ]);
  });

  it("may not be missing, or Cloudflare keeps every trace", () => {
    const { headSamplingRate: _, ...traces } = worker.observability.traces;
    expect(problemsOf({ ...worker.observability, traces })).toEqual([
      "The production setting observability.traces.headSamplingRate must be a number from 0 to 1.",
    ]);
  });

  it("may be all of them, which the deploy says", () => {
    expect([0, 0.1, 1].flatMap(rateProblems)).toEqual([]);
    expect(settingNotes(null, 0.1)).toEqual([]);
    expect(settingNotes(null, 1)).toEqual([expect.stringContaining("TRACE_SAMPLE_RATE is 1,")]);
  });
});
