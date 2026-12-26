// api layer: the Worker entry. Wiring only, no logic.
import { createApp } from "./app/app.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";

const app = createApp({ resolveKey: remoteKeyResolver });

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
