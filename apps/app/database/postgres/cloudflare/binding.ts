import { bindings } from "cf/config";

import type { Mode } from "../../../hosting/modes.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";
import { appUrl } from "../local.ts";
// The ID of the production Hyperdrive config. All zeros until somebody makes it.
import made from "./made.json" with { type: "json" };

const localBinding = (mode: Mode) => {
  const name = `lugsail_${mode}`;

  return { id: name, dev: { connectionString: appUrl(name) } };
};

export const databaseFor = ((mode: Mode) => ({
  binding: bindings.hyperdrive(
    mode === "production"
      ? // Turn query caching off on this Hyperdrive config. It is on by default, and serves reads
        // up to a minute old.
        { id: made.id }
      : localBinding(mode),
  ),
  worker: {
    compatibilityFlags: ["nodejs_compat"],
    // Change this to the region of your database. A request makes several round trips to it.
    placement: { region: "aws:us-east-1" },
  },
})) satisfies CloudflareDatabase<Hyperdrive>["databaseFor"];
