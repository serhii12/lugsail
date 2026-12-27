import { Effect } from "effect";

import type { Call, Door, Role, SignIn } from "../../src/server/business/action/action.ts";
import { TenantId, UserId } from "../../src/server/foundation/ids.ts";
import { userNamed } from "./people.ts";

export const TENANT = TenantId.make("5e0b7c1a-6f0d-4c55-9a53-0d6f3b1c2e4f");

export const userWithId = (id: string, signedInWith: SignIn = "session") => ({
  userId: UserId.make(id),
  signedInWith,
});

export const userCalled = (name: string, signedInWith: SignIn = "session") => ({
  userId: userNamed(name),
  signedInWith,
});

// A call with no account, no tenant and no key. Each test adds what it is about.
export const publicCall = (door: Door = "http"): Call => ({
  caller: { door, user: null, membership: null },
  idempotencyKey: null,
  passesBotCheck: Effect.succeed(true),
  payment: null,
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
