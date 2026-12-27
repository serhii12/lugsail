import { bindings } from "cf/config";

import type { Mode } from "../../../hosting/modes.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
import { appUrl } from "../local.ts";

const localBinding = (mode: Mode) => {
  const name = `lugsail_${mode}`;

  return { id: name, dev: { connectionString: appUrl(name) } };
};

export const databaseFor = ((mode: Mode) => ({
  binding: bindings.hyperdrive(
    mode === "production"
      ? // Turn query caching off on this Hyperdrive config. It is on by default, and serves reads
        // up to a minute old.
        { id: "00000000000000000000000000000000" }
      : localBinding(mode),
  ),
  worker: {
    compatibilityFlags: ["nodejs_compat"],
    // Change this to the region of your database. A request makes several round trips to it.
    placement: { region: "aws:us-east-1" },
  },
})) satisfies CloudflareDatabase<Hyperdrive>["databaseFor"];
