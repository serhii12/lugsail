// api layer: the Worker entry. Wiring only, no logic.
import { tracing } from "cloudflare:workers";

import { liveServices } from "#database/composition";

import { BOT_CHECK, SIGN_IN } from "../../settings.ts";
import { createApp } from "./app/app.ts";
import { turnstile } from "./app/bot-check.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";
import { envIdentityProvider } from "./app/oidc.ts";
import { cloudflareTracing } from "./foundation/cloudflare-tracing.ts";

const app = createApp({
  services: liveServices,
  newestMigration: NEWEST_MIGRATION,
  signIn:
    SIGN_IN === null
      ? null
      : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
  botCheck: BOT_CHECK ? turnstile() : null,
  tracing: cloudflareTracing(tracing),
});

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
