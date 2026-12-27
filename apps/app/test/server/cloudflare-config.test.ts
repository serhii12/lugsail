import { describe, expect, it } from "vite-plus/test";

import cloudflareConfig, { rateLimitNamespace } from "../../cloudflare.config.ts";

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
