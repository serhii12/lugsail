import { tracing } from "cloudflare:workers";
import { Redacted } from "effect";
import { type ExecutionContext, Hono } from "hono";

// The Worker entry of the dev and e2e modes. The production entry is src/server/index.ts.
// The differences, and nothing else: sign-in goes to the fake IdP (fake-idp.ts), mounted at
// /__e2e/idp, which approves at once, /__e2e/text answers with text made in the Worker, /__e2e/r has a
// page made from data, and the check against bots is off.
// The database, sessions, cookies, CSRF checks, rate limits and assets are the real thing.
import { liveServices } from "#database/composition";

import { SIGN_IN } from "../../../settings.ts";
import { type AppDependencies, createApp } from "../app/app.ts";
import { cloudflareJobs } from "../app/cloudflare-jobs.ts";
import type { AppEnv } from "../app/env.ts";
import { createJobRunner, readyJobs } from "../app/jobs.ts";
import { remoteKeyResolver } from "../app/middleware/authenticate.ts";
import { oidcProvider } from "../app/oidc.ts";
import { createShell } from "../app/shell.ts";
import { signInEnv, type SignInEnv } from "../app/sign-in-env.ts";
import { cloudflareTracing } from "../foundation/cloudflare-tracing.ts";
import { createFakeIdp } from "./fake-idp.ts";
import { resultPages } from "./result-page.tsx";
import { workerText } from "./text.ts";

const IDP_PATH = "/__e2e/idp";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

let idp: ReturnType<typeof createFakeIdp> | undefined;

const fakeIdpFor = (env: SignInEnv) => {
  idp ??= createFakeIdp({
    issuer: env.AUTH_ISSUER,
    authorizationEndpoint: `${env.APP_ORIGIN}${IDP_PATH}/authorize`,
    clientId: env.AUTH_CLIENT_ID,
    clientSecret: env.AUTH_CLIENT_SECRET,
  });

  return idp;
};

const fakeProvider = (env: SignInEnv) =>
  oidcProvider(
    {
      issuer: new URL(env.AUTH_ISSUER),
      clientId: env.AUTH_CLIENT_ID,
      clientSecret: Redacted.make(env.AUTH_CLIENT_SECRET),
      redirectUri: new URL("/auth/callback", env.APP_ORIGIN).href,
      idTokenAlgorithm: env.AUTH_ID_TOKEN_ALG,
    },
    fakeIdpFor(env).fetcher,
  );

const host = { services: liveServices, tracing: cloudflareTracing(tracing) };

const jobs = cloudflareJobs(createJobRunner(host, readyJobs));

const dependencies: AppDependencies = {
  ...host,
  signIn:
    SIGN_IN === null ? null : { resolveKey: remoteKeyResolver, identityProvider: fakeProvider },
  botCheck: null,
  wakeJobs: jobs.wake,
};

const app = createApp(dependencies);
const pages = createShell(dependencies, new Hono<AppEnv>(), resultPages);

// Explicit parameter types, no `satisfies`: Env is inferred from cloudflare.config.ts.
// Checked in test/server/worker-types.test.ts instead.
export default {
  scheduled: jobs.scheduled,
  fetch: async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);

    // The fake IdP signs anyone in. This Worker answers on this machine only.
    if (!LOCAL_HOSTS.has(url.hostname)) {
      return new Response("This Worker signs anyone in, so it runs on localhost only.", {
        status: 403,
      });
    }

    if (SIGN_IN !== null && url.pathname.startsWith(`${IDP_PATH}/`)) {
      const inner = new URL(url.pathname.slice(IDP_PATH.length) + url.search, url.origin);

      return fakeIdpFor(signInEnv(env)).app.fetch(new Request(inner, request), env, ctx);
    }

    if (url.pathname === "/__e2e/text") {
      return workerText(url);
    }

    if (url.pathname === "/__e2e/r") {
      return pages.fetch(request, env, ctx);
    }

    return app.fetch(request, env, ctx);
  },
};
