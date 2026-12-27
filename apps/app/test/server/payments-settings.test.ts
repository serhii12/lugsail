import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { HostEnv } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import { captureEvents } from "../support/logs.ts";
import { testDependencies, testEnv } from "../support/server.ts";
import { buyResult } from "../support/shop-products.ts";
import { STRIPE_ENV } from "../support/shop.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const LIVE = {
  APP_ORIGIN: "https://harbor.example",
  STRIPE_API: "https://api.stripe.com",
  STRIPE_SECRET_KEY: "rk_live_1",
  STRIPE_WEBHOOK_SECRET: "whsec_1",
};

const readiness = async (
  payments: ReturnType<typeof stripePayments> | null,
  env: Partial<HostEnv>,
) => {
  const events = captureEvents();
  const app = createApp({ ...testDependencies(), payments });
  const { status } = await app.request("/api/health/ready", {}, { ...testEnv(), ...env });

  return [status, events.last().settings];
};

describe("an app that sells something", () => {
  it("is ready with live settings, and on this machine with those of a sandbox", async () => {
    expect(await readiness(stripePayments(), LIVE)).toEqual([200, "ready"]);
    expect(await readiness(stripePayments(), STRIPE_ENV)).toEqual([200, "ready"]);
  });

  it.each([
    ["STRIPE_SECRET_KEY", " "],
    ["STRIPE_SECRET_KEY", "sk_live_1"],
    ["STRIPE_SECRET_KEY", "rk_test_1"],
    ["STRIPE_WEBHOOK_SECRET", ""],
    ["STRIPE_WEBHOOK_SECRET", "1"],
    ["STRIPE_API", "https://api.stripe.example"],
  ])("is not ready when %s is %j", async (name, value) => {
    expect(await readiness(stripePayments(), { ...LIVE, [name]: value })).toEqual([
      503,
      expect.stringMatching(new RegExp(`^${name} `, "u")),
    ]);
  });
});

describe("an app with payments off", () => {
  it("is not ready while an action has a price", async () => {
    expect(await readiness(null, {})).toEqual([
      503,
      expect.stringMatching(new RegExp(`^PAYMENTS is null.*${buyResult.action.name}`, "u")),
    ]);
  });

  it("has no webhook", async () => {
    const app = createApp(testDependencies());
    const { status } = await app.request("/api/stripe/webhook", { method: "POST" }, testEnv());

    expect(status).toBe(404);
  });
});
