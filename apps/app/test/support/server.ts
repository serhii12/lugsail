// Shared fixtures for HTTP tests: a real ES256 key pair, signed tokens, fake bindings.
// Only storage is swapped, through Effect layers. Nothing is mocked.
import { Layer, Redacted } from "effect";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import type { AppDependencies } from "../../src/server/app/app.ts";
import { oidcProvider } from "../../src/server/app/oidc.ts";
import type { LayerFactory } from "../../src/server/app/run-effect.ts";
import type { SessionStore } from "../../src/server/business/auth/session-store.ts";
import { memorySessionStore } from "../../src/server/business/auth/stores/memory.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/stores/memory.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeIdp, IDP_ISSUER } from "./idp.ts";

const ISSUER = "https://auth.test/";
export const AUDIENCE = "lugsail-api";
export const APP_ORIGIN = "http://localhost:5173";

const allow: RateLimit = { limit: () => Promise.resolve({ success: true }) };
export const deny: RateLimit = { limit: () => Promise.resolve({ success: false }) };

// Every binding the routes read. D1 is replaced by layers.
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
export const memoryLayers = (
  sessions: Layer.Layer<SessionStore> = memorySessionStore(),
): LayerFactory => {
  const stores = Layer.mergeAll(sessions, memoryIdempotencyStore());

  return () => stores;
};

// Fresh stores and a fresh IdP per call.
export const testApp = (sessions?: Layer.Layer<SessionStore>) => {
  const idp = createFakeIdp();

  const identityProvider = oidcProvider(
    {
      issuer: new URL(IDP_ISSUER),
      clientId: CLIENT_ID,
      clientSecret: Redacted.make(CLIENT_SECRET),
      redirectUri: `${APP_ORIGIN}/auth/callback`,
      idTokenAlgorithm: "ES256",
    },
    idp.fetcher,
  );

  const dependencies: AppDependencies = {
    resolveKey: () => createLocalJWKSet({ keys: [publicJwk] }),
    layers: memoryLayers(sessions),
    identityProvider: () => identityProvider,
  };

  return { dependencies, idp };
};

export const testDependencies = (sessions?: Layer.Layer<SessionStore>): AppDependencies =>
  testApp(sessions).dependencies;
