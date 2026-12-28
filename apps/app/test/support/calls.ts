import { Effect } from "effect";

import type { Agent, Call, Door, Role } from "../../src/server/business/action/action.ts";
import { ClientId, TenantId, UserId } from "../../src/server/foundation/ids.ts";
import { userNamed } from "./people.ts";
import type { SignIn } from "./requests.ts";

export const TENANT = TenantId.make("5e0b7c1a-6f0d-4c55-9a53-0d6f3b1c2e4f");

// Software with a name and every right, so that only what a test is about can stop it.
export const AGENT: Agent = { clientId: ClientId.make("harbor-cli"), may: "write" };

const agentOf = (how: SignIn): Agent | null => (how === "token" ? AGENT : null);

export const userWithId = (id: string, how: SignIn = "session") => ({
  userId: UserId.make(id),
  agent: agentOf(how),
});

export const userCalled = (name: string, how: SignIn = "session") => ({
  userId: userNamed(name),
  agent: agentOf(how),
});

// A call with no account, no tenant and no key. Each test adds what it is about.
export const publicCall = (door: Door = "http"): Call => ({
  caller: { door, user: null, membership: null },
  readOnly: false,
  idempotencyKey: null,
  passesBotCheck: Effect.succeed(true),
  payment: null,
  deadline: Number.MAX_SAFE_INTEGER,
});

export const callFrom = (door: Door, how: SignIn, role: Role): Call => ({
  ...publicCall(door),
  caller: {
    door,
    user: userCalled("ana", how),
    membership: { tenantId: TENANT, role },
  },
  idempotencyKey: "key-12345",
});
