import type { LocalMode } from "../hosting/modes.ts";

// What the command-line scripts run on a database adapter. The "#database/*" line in package.json
// picks the adapter, for them, the server and the browser tests.
export interface DatabaseTooling {
  // Makes the local database ready. In e2e mode it starts empty each time.
  readonly prepare: (mode: LocalMode) => Promise<void>;
}
