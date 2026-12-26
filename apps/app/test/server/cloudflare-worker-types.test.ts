// Both Worker entries must be valid Cloudflare handlers. Type-only: nothing is imported at
// runtime, because the entries load Workers-only modules.
import { describe, expectTypeOf, it } from "vite-plus/test";

import type endToEnd from "../../hosting/cloudflare/e2e-entry.ts";
import type production from "../../hosting/cloudflare/entry.ts";

describe("worker entries", () => {
  it("are ExportedHandlers for this Env", () => {
    expectTypeOf<typeof production>().toExtend<ExportedHandler<Env>>();
    expectTypeOf<typeof endToEnd>().toExtend<ExportedHandler<Env>>();
  });
});
