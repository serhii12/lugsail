import { Effect } from "effect";

import type { Call, Door, Role, SignIn } from "../../src/server/business/action/action.ts";
import { TenantId, UserId } from "../../src/server/foundation/ids.ts";

export const TENANT = TenantId.make("5e0b7c1a-6f0d-4c55-9a53-0d6f3b1c2e4f");

export const userCalled = (userId: string, signedInWith: SignIn = "session") => ({
  userId: UserId.make(userId),
  signedInWith,
});

// A call with no account, no tenant and no key. Each test adds what it is about.
export const publicCall = (door: Door = "http"): Call => ({
  caller: { door, user: null, membership: null },
  approval: null,
  idempotencyKey: null,
  passesBotCheck: Effect.succeed(true),
  deadline: Number.MAX_SAFE_INTEGER,
});

export const callFrom = (door: Door, signedInWith: SignIn, role: Role): Call => ({
  ...publicCall(door),
  caller: {
    door,
    user: userCalled("ana", signedInWith),
    membership: { tenantId: TENANT, role },
  },
  idempotencyKey: "key-12345",
});
