// Says what the command-line scripts run on a database adapter.

import type { LocalMode } from "../hosting/modes.ts";

export interface DatabaseTooling {
  // In e2e mode the local database starts empty each time.
  readonly prepare: (mode: LocalMode) => Promise<void>;
}
