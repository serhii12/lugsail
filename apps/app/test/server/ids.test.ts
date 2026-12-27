import { Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import type { TenantId as TenantIdType } from "../../src/server/foundation/ids.ts";
import { newUserId, TenantId, UserId } from "../../src/server/foundation/ids.ts";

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

  it("accept only a UUID that this app made for a user, in lower case", () => {
    const isUserId = Schema.is(UserId);
    const id = newUserId();

    expect(isUserId(id)).toBe(true);
    expect(
      [
        // Each of these could be mistaken for a caller with no account.
        "",
        "anyone",
        "null",
        "undefined",
        null,
        undefined,
        "person|ana",
        "0B9F3C1E-6A53-4C1F-9D53-0D6A6F0F7B11",
        "0b9f3c1e-6a53-7c1f-9d53-0d6a6f0f7b11",
        `${id}\n`,
        ` ${id}`,
      ].filter(isUserId),
    ).toEqual([]);
  });
});
