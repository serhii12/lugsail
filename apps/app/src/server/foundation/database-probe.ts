// Tells the readiness check whether the database can safely serve requests.
import { Context, type Effect } from "effect";

export interface DatabaseProbeContract {
  // `newest` is the newest migration that this release knows. "schema-behind" means that the database
  // did not run it, or that it is empty. A database that ran more is ready, so an older release can come
  // back. A database that does not answer is a defect.
  // "unsafe-role" means the connected role could read across tenants, or remove what keeps them apart.
  readonly check: (newest: string) => Effect.Effect<"ready" | "unsafe-role" | "schema-behind">;
}

export class DatabaseProbe extends Context.Service<DatabaseProbe, DatabaseProbeContract>()(
  "DatabaseProbe",
) {}
