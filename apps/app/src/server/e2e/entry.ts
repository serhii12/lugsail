// e2e only: the Worker entry for browser tests (`--mode e2e`). The production entry is
// src/server/index.ts. One difference, and nothing else: sign-in goes to the fake IdP
// (fake-idp.ts), mounted at /__e2e/idp. It approves at once.
// D1, sessions, cookies, CSRF checks, rate limits and assets are the real thing.
import { Layer, Redacted } from "effect";
import type { ExecutionContext } from "hono";

import { createApp } from "../app/app.ts";
import { remoteKeyResolver } from "../app/middleware/authenticate.ts";
import { oidcProvider } from "../app/oidc.ts";
import { d1SessionStore } from "../business/auth/stores/d1.ts";
import { d1IdempotencyStore } from "../business/idempotency/stores/d1.ts";
import { applyMigrations } from "../foundation/migrations.ts";
import { createFakeIdp } from "./fake-idp.ts";

const IDP_PATH = "/__e2e/idp";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The same migration files production applies. A database from an earlier run gets only
// the files it has not seen, tracked the way `cf d1 migrations apply` tracks them.
const MIGRATIONS = import.meta.glob<string>("../../../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

let schemaReady: Promise<void> | undefined;

const ensureSchema = (db: D1Database): Promise<void> => {
  schemaReady ??= applyMigrations(db, MIGRATIONS).then(() => undefined);

  return schemaReady;
};

let idp: ReturnType<typeof createFakeIdp> | undefined;

const fakeIdpFor = (env: Env) => {
  idp ??= createFakeIdp({
    issuer: env.AUTH_ISSUER,
    authorizationEndpoint: `${env.APP_ORIGIN}${IDP_PATH}/authorize`,
    clientId: env.AUTH_CLIENT_ID,
    clientSecret: env.AUTH_CLIENT_SECRET,
  });

  return idp;
};

const app = createApp({
  resolveKey: remoteKeyResolver,
  layers: (c) => Layer.mergeAll(d1SessionStore(c.env.DB), d1IdempotencyStore(c.env.DB)),
  identityProvider: (env) =>
    oidcProvider(
      {
        issuer: new URL(env.AUTH_ISSUER),
        clientId: env.AUTH_CLIENT_ID,
        clientSecret: Redacted.make(env.AUTH_CLIENT_SECRET),
        redirectUri: new URL("/auth/callback", env.APP_ORIGIN).href,
        idTokenAlgorithm: env.AUTH_ID_TOKEN_ALG,
      },
      fakeIdpFor(env).fetcher,
    ),
});

// Explicit parameter types, no `satisfies`: Env is inferred from cloudflare.config.ts.
// Checked in test/server/worker-types.test.ts instead.
export default {
  fetch: async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);

    // The fake IdP signs anyone in. This Worker answers on this machine only.
    if (!LOCAL_HOSTS.has(url.hostname)) {
      return new Response("The e2e Worker runs on localhost only.", { status: 403 });
    }

    await ensureSchema(env.DB);

    if (url.pathname.startsWith(`${IDP_PATH}/`)) {
      const inner = new URL(url.pathname.slice(IDP_PATH.length) + url.search, url.origin);

      return fakeIdpFor(env).app.fetch(new Request(inner, request), env, ctx);
    }

    return app.fetch(request, env, ctx);
  },
};
