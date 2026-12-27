import type { LocalMode } from "./modes.ts";

export const FAKE_STRIPE = "https://stripe.e2e";

// The local modes have a Stripe of their own, with a page where nobody pays with real money. The dev mode
// talks to a sandbox when the shell has its key and signing secret: docs/deploy.md.
export const localStripe = (mode: LocalMode, shell: NodeJS.ProcessEnv) => {
  const { STRIPE_SANDBOX_KEY: key = "", STRIPE_SANDBOX_WEBHOOK_SECRET: secret = "" } = shell;

  return mode === "dev" && key !== "" && secret !== ""
    ? {
        STRIPE_API: "https://api.stripe.com",
        STRIPE_SECRET_KEY: key,
        STRIPE_WEBHOOK_SECRET: secret,
      }
    : {
        STRIPE_API: FAKE_STRIPE,
        STRIPE_SECRET_KEY: "rk_test_local",
        STRIPE_WEBHOOK_SECRET: "whsec_local",
      };
};
