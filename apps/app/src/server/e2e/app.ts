import { Redacted } from "effect";
import { type ExecutionContext, Hono } from "hono";

import type { HostEnv } from "../../../hosting/host.ts";
import { SIGN_IN } from "../../../settings.ts";
import { type AppDependencies, createApp } from "../app/app.ts";
import type { AppEnv } from "../app/env.ts";
import { remoteKeyResolver } from "../app/middleware/authenticate.ts";
import { oidcProvider } from "../app/oidc.ts";
import { createShell } from "../app/shell.ts";
import { signInEnv, type SignInEnv } from "../app/sign-in-env.ts";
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

// The app of the dev and e2e modes, for the entry of each host. The differences from production, and
// nothing else: sign-in goes to the fake IdP (fake-idp.ts), mounted at /__e2e/idp, which approves at
// once, /__e2e/text answers with text made on the server, /__e2e/r has a page made from data, and the
// check against bots is off.
// The database, sessions, cookies, CSRF checks, rate limits and files are the real thing.
export const localApp = <E extends HostEnv>(
  host: Pick<AppDependencies<E>, "services" | "tracing" | "callerAddress">,
) => {
  const dependencies: AppDependencies<E> = {
    ...host,
    signIn:
      SIGN_IN === null ? null : { resolveKey: remoteKeyResolver, identityProvider: fakeProvider },
    botCheck: null,
  };

  const app = createApp(dependencies);
  const pages = createShell(dependencies, new Hono<AppEnv>(), resultPages);

  return {
    fetch: async (request: Request, env: E, ctx?: ExecutionContext): Promise<Response> => {
      const url = new URL(request.url);

      // The fake IdP signs anyone in. This server answers on this machine only.
      if (!LOCAL_HOSTS.has(url.hostname)) {
        return new Response("This server signs anyone in, so it runs on localhost only.", {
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
};
