// api layer: the Worker entry. Wiring only, no logic.
import { liveServices } from "#database/composition";

import { BOT_CHECK, SIGN_IN } from "../../settings.ts";
import { createApp } from "./app/app.ts";
import { turnstile } from "./app/bot-check.ts";
import { remoteKeyResolver } from "./app/middleware/authenticate.ts";
import { envIdentityProvider } from "./app/oidc.ts";

const app = createApp({
  services: liveServices,
  signIn:
    SIGN_IN === null
      ? null
      : { resolveKey: remoteKeyResolver, identityProvider: envIdentityProvider },
  botCheck: BOT_CHECK ? turnstile() : null,
});

export default {
  fetch: (request: Request, env: Env, executionCtx: ExecutionContext) =>
    request.url.endsWith("/__e2e")
      ? new Response("fake-idp-key")
      : app.fetch(request, env, executionCtx),
} satisfies ExportedHandler<Env>;
