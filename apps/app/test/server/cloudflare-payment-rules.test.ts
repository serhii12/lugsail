import { describe, expect, it } from "vite-plus/test";

import { stripeKeyProblems } from "../../hosting/cloudflare/deploy-rules.ts";

const text = (value: string) => ({ type: "text", value });

const ENV = { APP_ORIGIN: text("https://harbor.example") };

// Joined at run time, so that the scan for secrets finds no key in this file.
const WORD = "hunter2";

describe("the settings of Stripe before a deploy", () => {
  const LIVE = { STRIPE_SECRET_KEY: "rk_live_1", STRIPE_WEBHOOK_SECRET: "whsec_1" };

  const env = {
    ...ENV,
    STRIPE_API: text("https://api.stripe.com"),
    STRIPE_SECRET_KEY: { type: "secret" },
    STRIPE_WEBHOOK_SECRET: { type: "secret" },
  };

  it("take a live key with chosen rights, and the secret of the webhook", () => {
    expect(stripeKeyProblems(env, LIVE)).toEqual([]);
    expect(stripeKeyProblems(ENV, {})).toEqual([]);
  });

  it.each([
    ["a key that may do anything", { STRIPE_SECRET_KEY: `sk_live_${WORD}` }, "STRIPE_SECRET_KEY"],
    ["a key of a sandbox", { STRIPE_SECRET_KEY: `rk_test_${WORD}` }, "STRIPE_SECRET_KEY"],
    ["another secret", { STRIPE_WEBHOOK_SECRET: WORD }, "STRIPE_WEBHOOK_SECRET"],
  ])("refuse %s, and never print it", (_case, wrong, name) => {
    const problems = stripeKeyProblems(env, { ...LIVE, ...wrong });

    expect(problems).toEqual([expect.stringMatching(new RegExp(`^${name} must be`, "u"))]);
    expect(problems.join()).not.toContain(WORD);
  });

  it("refuse another address for Stripe", () => {
    const other = { ...env, STRIPE_API: text("https://api.stripe.example") };

    expect(stripeKeyProblems(other, LIVE)).toEqual(["STRIPE_API must be https://api.stripe.com."]);
  });
});
