declare const NEWEST_MIGRATION: string;

declare module "virtual:payments" {
  import type { PaymentsHost } from "./app/services.ts";

  export const stripePayments: (() => PaymentsHost) | null;
}
