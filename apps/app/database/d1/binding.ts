import { bindings } from "cf/config";

import type { DatabaseAdapter, Mode } from "../adapter.ts";

// The migrations use this ID too. Local files are found by the ID of their database.
export const databaseFor = ((mode: Mode) => ({
  binding: bindings.d1(
    mode === "production"
      ? { id: "00000000-0000-0000-0000-000000000000" }
      : { id: `lugsail-${mode}-db` },
  ),
  worker: {},
})) satisfies DatabaseAdapter<D1Database>["databaseFor"];
