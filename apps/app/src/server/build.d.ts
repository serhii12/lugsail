// Set by vite.config.ts.
declare const NEWEST_MIGRATION: string;

// Null when PAYMENTS in settings.ts is null.
declare module "virtual:payments" {
  import type { PaymentsHost } from "./app/services.ts";

  export const stripePayments: (() => PaymentsHost) | null;
}
