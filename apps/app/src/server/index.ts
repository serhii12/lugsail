// api layer: the Worker entry. Wiring only, no logic.
import { createApp } from "./app/app.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";

const app = createApp({ resolveKey: remoteKeyResolver });

// Checked against ExportedHandler<Env> in test/server/worker-types.test.ts. A `satisfies`
// here would make Env circular: Env is inferred from the config that imports this file.
export default {
  fetch: app.fetch,
};
