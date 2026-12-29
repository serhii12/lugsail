import { bindings } from "cf/config";

import type { Mode } from "../../../hosting/modes.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
import made from "./made.json" with { type: "json" };

const localId = (mode: Mode) => `lugsail-${mode}-db`;

export const databaseFor = ((mode: Mode) => ({
  binding: bindings.d1({ id: mode === "production" ? made.id : localId(mode) }),
  // The cost: /assets/* goes through the Worker, so a user far from the database pays one trip
  // there.
  worker: { placement: { mode: "smart" } },
})) satisfies CloudflareDatabase<D1Database>["databaseFor"];
