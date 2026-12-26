// app: the Hono environment shared by every route and middleware.
import type { Principal } from "../business/auth/principal.ts";
import type { WideEvent } from "../foundation/telemetry.ts";

export interface AppEnv {
  Bindings: Env;
  Variables: {
    requestId: string;
    event: WideEvent;
    principal?: Principal;
  };
}
