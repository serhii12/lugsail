import { bindings } from "cf/config";

import type { Mode } from "../../../hosting/modes.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
import made from "./made.json" with { type: "json" };

const localId = (mode: Mode) => `lugsail-${mode}-db`;

export const databaseFor = ((mode: Mode) => ({
  binding: bindings.d1({ id: mode === "production" ? made.id : localId(mode) }),
  worker: { placement: { mode: "smart" } },
})) satisfies CloudflareDatabase<D1Database>["databaseFor"];
