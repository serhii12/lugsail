// The Worker entry. Wiring only, no logic.
import { tracing } from "cloudflare:workers";

import { liveServices } from "#database/cloudflare/composition";

import { BOT_CHECK, SIGN_IN } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { turnstile } from "../../src/server/app/bot-check.ts";
import { remoteKeyResolver } from "../../src/server/app/middleware/authenticate.ts";
import { envIdentityProvider } from "../../src/server/app/oidc.ts";
import { cloudflareTracing } from "../../src/server/foundation/cloudflare-tracing.ts";
import { callerAddress } from "./caller-address.ts";

const app = createApp<Env>({
  services: liveServices,
  signIn:
    SIGN_IN === null
      ? null
      : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
  botCheck: BOT_CHECK ? turnstile() : null,
  tracing: cloudflareTracing(tracing),
  callerAddress,
});

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
