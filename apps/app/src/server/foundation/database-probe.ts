// Tells the readiness check whether the database can safely serve requests.

import { Context, type Effect } from "effect";

export interface DatabaseProbeContract {
  // "schema-behind" also means an empty database. One that ran more migrations is ready, so an
  // older release can come back. "unsafe-role" can read across tenants, or remove what keeps them
  // apart. No answer is a defect.
  readonly check: Effect.Effect<"ready" | "unsafe-role" | "schema-behind">;
}

export class DatabaseProbe extends Context.Service<DatabaseProbe, DatabaseProbeContract>()(
  "DatabaseProbe",
) {}
