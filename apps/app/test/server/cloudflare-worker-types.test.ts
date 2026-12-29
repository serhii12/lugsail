import { describe, expectTypeOf, it } from "vite-plus/test";

import type endToEnd from "../../hosting/cloudflare/e2e-entry.ts";
import type production from "../../hosting/cloudflare/entry.ts";

// Type-only: the entries load Workers-only modules, so nothing is imported at runtime.
describe("worker entries", () => {
  it("are ExportedHandlers for this Env", () => {
    expectTypeOf<typeof production>().toExtend<ExportedHandler<Env>>();
    expectTypeOf<typeof endToEnd>().toExtend<ExportedHandler<Env>>();
  });
});
