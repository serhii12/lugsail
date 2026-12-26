// Tells the readiness check whether the database can safely serve requests.
import { Context, type Effect } from "effect";

export interface DatabaseProbeContract {
  // "unsafe-role" means the connected role could read or change data across tenants.
  readonly check: Effect.Effect<"ready" | "unsafe-role">;
}

export class DatabaseProbe extends Context.Service<DatabaseProbe, DatabaseProbeContract>()(
  "DatabaseProbe",
) {}
