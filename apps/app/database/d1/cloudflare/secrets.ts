import type { CloudflareDatabase } from "../../cloudflare.ts";

export const SECRETS = {
  shell: [],
  typed: [],
} satisfies CloudflareDatabase<D1Database>["SECRETS"];
