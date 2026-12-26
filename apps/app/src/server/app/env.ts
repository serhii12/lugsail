// app: the Hono environment shared by every route and middleware.
import type { ManagedRuntime } from "effect";

import type { Principal } from "../business/auth/auth.ts";
import type { WideEvent } from "../foundation/telemetry.ts";
import type { Services } from "./services.ts";

export interface AppEnv {
  Bindings: Env;
  Variables: {
    requestId: string;
    event: WideEvent;
    principal?: Principal;
    runtime: ManagedRuntime.ManagedRuntime<Services, never>;
    // No new work starts after this time. The signal then cancels the calls to other services.
    deadline: number;
    signal: AbortSignal;
    // Set once the request has claimed an idempotency key.
    holdsKey?: boolean;
  };
}
