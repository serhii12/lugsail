import { bindings } from "cf/config";

import type { DatabaseAdapter, Mode } from "../adapter.ts";
import { appUrl } from "./local.ts";

export const databaseFor = ((mode: Mode) => ({
  binding: bindings.hyperdrive(
    mode === "production"
      ? // Turn query caching off on this Hyperdrive config. It is on by default, and serves reads
        // up to a minute old.
        { id: "00000000000000000000000000000000" }
      : { id: `lugsail-${mode}`, dev: { connectionString: appUrl(`lugsail_${mode}`) } },
  ),
  worker: {
    compatibilityFlags: ["nodejs_compat"],
    // Change this to the region of your database. A request makes several round trips to it.
    placement: { region: "aws:us-east-1" },
  },
})) satisfies DatabaseAdapter<Hyperdrive>["databaseFor"];
