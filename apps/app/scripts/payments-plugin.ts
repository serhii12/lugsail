import { join } from "node:path";

import type { Plugin } from "vite-plus";

import { PAYMENTS } from "../settings.ts";

const NAME = "virtual:payments";
const OFF = "\0no-payments";

// Gives the server the code for Stripe only when payments are on. A plain import would carry it also
// behind a condition that is never true.
export const paymentsPlugin = (): Plugin => ({
  name: "payments",
  resolveId: (source) => {
    if (source !== NAME) {
      return null;
    }

    return PAYMENTS === null ? OFF : join(import.meta.dirname, "../src/server/app/stripe.ts");
  },
  load: (id) => (id === OFF ? "export const stripePayments = null;" : null),
});
