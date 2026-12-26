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
    // The services of this request, and the time after which its database work stops.
    runtime: ManagedRuntime.ManagedRuntime<Services, never>;
    deadline: number;
  };
}
