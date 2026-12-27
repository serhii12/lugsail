import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { rateLimitNamespace } from "../../cloudflare.config.ts";
import { settingProblems } from "../../hosting/cloudflare/deploy-rules.ts";

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

const LIMITERS = ["API_LIMITER", "IP_LIMITER", "AUTH_LIMITER"] as const;

const namespacesOf = (app: string) => LIMITERS.map((limiter) => rateLimitNamespace(app, limiter));

// The limit counts for a cron run too, which takes up to a hundred steps.
it("gives a run 30 seconds of CPU time", () => {
  expect(worker.limits).toEqual({ cpuMs: 30_000, subrequests: 1_000 });
});

// Cloudflare shares the counters of one namespace between all Workers of an account.
describe("the namespaces of the rate limits", () => {
  it("differ between two apps, and stay the same for one", () => {
    const ids = [...namespacesOf("harbor"), ...namespacesOf("quay")];

    expect(new Set(ids).size).toBe(6);
    expect(namespacesOf("harbor")).toEqual(ids.slice(0, 3));
    // A positive whole number as text. It fits in 32 bits with a sign.
    expect(ids.filter((id) => !/^[1-9]\d*$/u.test(id) || Number(id) >= 2 ** 31)).toEqual([]);
  });

  it("come from the name of the production Worker", () => {
    const { API_LIMITER, IP_LIMITER, AUTH_LIMITER } = worker.env;

    expect([API_LIMITER, IP_LIMITER, AUTH_LIMITER].map(({ namespace }) => namespace)).toEqual(
      namespacesOf(worker.name),
    );
  });
});

type Observability = NonNullable<Parameters<typeof settingProblems>[0]["observability"]>;

const problemsWith = (change: Observability) =>
  settingProblems({ ...worker, observability: { ...worker.observability, ...change } }).filter(
    (problem) => problem.includes("enabled"),
  );

describe("logs and Issues", () => {
  it("are on, and a release passes only with both", () => {
    expect(worker.observability).toMatchObject({ enabled: true, issues: { enabled: true } });
    expect(problemsWith({})).toEqual([]);
  });

  it.each([
    ["observability is off", { enabled: false }, "observability.enabled"],
    ["observability is not set", { enabled: undefined }, "observability.enabled"],
    ["only its logs are off", { logs: { enabled: false } }, "observability.logs.enabled"],
    ["Issues is off", { issues: { enabled: false } }, "observability.issues.enabled"],
    ["Issues is not set", { issues: undefined }, "observability.issues.enabled"],
  ])("stop a release when %s", (_name, change, setting) => {
    expect(problemsWith(change)).toEqual([
      expect.stringContaining(`The production setting ${setting} must be true`),
    ]);
  });
});
