// Shared fixtures for HTTP tests: a real ES256 key pair, signed tokens, a fake host.
// Only storage is swapped, through Effect layers. Nothing is mocked.
import { Effect, Layer, Redacted } from "effect";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import type { HostEnv, RateLimiter } from "../../hosting/host.ts";
import type { AppDependencies } from "../../src/server/app/app.ts";
import { type Fetcher as IdpFetcher, oidcProvider } from "../../src/server/app/oidc.ts";
import type { AppServices } from "../../src/server/app/services.ts";
import type { SessionStore } from "../../src/server/business/auth/auth.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import {
  memoryIdentityStore,
  memorySessionStore,
} from "../../src/server/business/auth/internal/stores/memory.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { memoryJobStore } from "../../src/server/business/jobs/internal/stores/memory.ts";
import { memoryMemberStore } from "../../src/server/business/members/internal/stores/memory.ts";
import { ordersLayer } from "../../src/server/business/orders/internal/service.ts";
import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import {
  memoryTenantStore,
  type Rows,
} from "../../src/server/business/tenants/internal/stores/memory.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeIdp, IDP_ISSUER } from "./idp.ts";

const ISSUER = "https://auth.test/";
export const AUDIENCE = "lugsail-api";
export const APP_ORIGIN = "http://localhost:5173";

const allow: RateLimiter = { limit: () => Promise.resolve({ success: true }) };
export const deny: RateLimiter = { limit: () => Promise.resolve({ success: false }) };

export const testEnv = () => ({
  AUTH_ISSUER: ISSUER,
  AUTH_AUDIENCE: AUDIENCE,
  AUTH_JWKS_URL: "https://auth.test/jwks",
  AUTH_CLIENT_ID: CLIENT_ID,
  AUTH_CLIENT_SECRET: CLIENT_SECRET,
  AUTH_ID_TOKEN_ALG: "ES256",
  APP_ORIGIN,
  API_LIMITER: allow,
  IP_LIMITER: allow,
  AUTH_LIMITER: allow,
  VERSION: { id: "test", tag: "test", timestamp: "0" },
});

const keys = await generateKeyPair("ES256");
const publicJwk = { ...(await exportJWK(keys.publicKey)), kid: "test-key", alg: "ES256" };

export const signToken = (
  sub: string,
  overrides: { audience?: string | string[]; expiresIn?: string } = {},
) =>
  new SignJWT()
    .setProtectedHeader({ alg: "ES256", kid: "test-key" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(overrides.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? "5m")
    .sign(keys.privateKey);

// Fresh in-memory stores per call, so tests never share state.
export const memoryServices = (
  sessions: Layer.Layer<SessionStore> = memorySessionStore(),
  idempotency: Layer.Layer<IdempotencyStore> = memoryIdempotencyStore(),
  rows: Rows = { tenants: new Map(), members: new Map(), events: [] },
): ((env?: HostEnv) => Layer.Layer<AppServices>) => {
  const services = Layer.mergeAll(
    authLayer.pipe(Layer.provide([memoryIdentityStore(), sessions])),
    idempotency,
    memoryJobStore(),
    memoryMemberStore(rows),
    memoryTenantStore(rows),
    ordersLayer(null).pipe(Layer.provide(memoryOrderStore())),
    Layer.succeed(DatabaseProbe)({ check: Effect.succeed("ready") }),
  );

  return () => services;
};

// Fresh stores and a fresh IdP per call. `slow` can delay the calls to the IdP.
export const testApp = (
  sessions?: Layer.Layer<SessionStore>,
  slow: (fetcher: IdpFetcher) => IdpFetcher = (fetcher) => fetcher,
) => {
  const idp = createFakeIdp();

  const identityProvider = oidcProvider(
    {
      issuer: new URL(IDP_ISSUER),
      clientId: CLIENT_ID,
      clientSecret: Redacted.make(CLIENT_SECRET),
      redirectUri: `${APP_ORIGIN}/auth/callback`,
      idTokenAlgorithm: "ES256",
    },
    slow(idp.fetcher),
  );

  const dependencies: AppDependencies = {
    services: memoryServices(sessions),
    signIn: {
      resolveKey: () => createLocalJWKSet({ keys: [publicJwk] }),
      identityProvider: () => identityProvider,
    },
    botCheck: null,
    email: null,
    wakeJobs: null,
    tracing: null,
    callerAddress: (request) => request.headers.get("x-test-address") ?? undefined,
  };

  return { dependencies, idp };
};

export const testDependencies = (sessions?: Layer.Layer<SessionStore>): AppDependencies =>
  testApp(sessions).dependencies;
