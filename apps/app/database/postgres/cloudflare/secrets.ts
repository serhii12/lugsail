import type { CloudflareDatabase } from "../../cloudflare.ts";

// The ID of a root certificate that a person gave to Cloudflare. It is no secret, but a log is no place
// for it.
export const CA_ID = "HYPERDRIVE_CA_CERTIFICATE_ID";

export const PASSWORD = "APP_ROLE_PASSWORD";

export const SECRETS = {
  shell: ["DATABASE_OWNER_URL", CA_ID],
  typed: [PASSWORD],
} satisfies CloudflareDatabase<Hyperdrive>["SECRETS"];
