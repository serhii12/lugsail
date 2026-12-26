import { bindings } from "cf/config";

import type { DatabaseAdapter, Mode } from "../adapter.ts";

// Local databases have an ID, because local files are found by it.
export const databaseFor = ((mode: Mode) => ({
  binding: bindings.d1(
    mode === "production" ? { name: "lugsail-db" } : { id: `lugsail-${mode}-db` },
  ),
  worker: {},
})) satisfies DatabaseAdapter<D1Database>["databaseFor"];
