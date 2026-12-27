import { bindings } from "cf/config";

import type { Mode } from "../../../hosting/modes.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
// The ID of the production database. All zeros until somebody makes it.
import made from "./made.json" with { type: "json" };

// Local files are found by the ID of their database.
const localId = (mode: Mode) => `lugsail-${mode}-db`;

// The migrations use this ID too.
export const databaseFor = ((mode: Mode) => ({
  binding: bindings.d1({ id: mode === "production" ? made.id : localId(mode) }),
  // Runs near the database once there is steady traffic. The cost: /assets/* goes through the Worker,
  // so the first load of a user far from the database pays one trip there.
  worker: { placement: { mode: "smart" } },
})) satisfies CloudflareDatabase<D1Database>["databaseFor"];
