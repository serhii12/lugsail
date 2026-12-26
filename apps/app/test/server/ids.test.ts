import { Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import type { TenantId as TenantIdType, UserId } from "../../src/server/foundation/ids.ts";
import { TenantId } from "../../src/server/foundation/ids.ts";

describe("IDs", () => {
  it("cannot be swapped", () => {
    expectTypeOf<TenantIdType>().not.toExtend<UserId>();
    expectTypeOf<UserId>().not.toExtend<TenantIdType>();
    expectTypeOf<string>().not.toExtend<TenantIdType>();
  });

  it("accept only a UUID for a tenant", () => {
    const isTenantId = Schema.is(TenantId);

    expect(isTenantId("0b9f3c1e-6a53-4c1f-9d53-0d6a6f0f7b11")).toBe(true);
    expect(["", "ana", "0b9f3c1e"].filter(isTenantId)).toEqual([]);
  });
});
