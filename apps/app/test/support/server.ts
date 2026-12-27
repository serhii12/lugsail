// Shared fixtures for HTTP tests: a fake issuer with real keys and signed tokens, a fake host.
// Only storage is swapped, through Effect layers. Nothing is mocked.
import { Effect, Layer } from "effect";

import type { HostEnv, RateLimiter } from "../../hosting/host.ts";
import type { AppDependencies } from "../../src/server/app/app.ts";
import {
  type Fetcher as IdpFetcher,
  type IdentityProvider,
  oidcProvider,
} from "../../src/server/app/oidc.ts";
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
import { CLIENT_SECRET, fakeIssuer, type FakeIssuer, fetcherOf, keysOf, PROVIDER } from "./idp.ts";

export const APP_ORIGIN = "http://localhost:5173";

const allow: RateLimiter = { limit: () => Promise.resolve({ success: true }) };
export const deny: RateLimiter = { limit: () => Promise.resolve({ success: false }) };

export const testEnv = () => ({
  AUTH_PROVIDERS: JSON.stringify([PROVIDER]),
  AUTH_CLIENT_SECRET: CLIENT_SECRET,
  APP_ORIGIN,
  API_LIMITER: allow,
  IP_LIMITER: allow,
  AUTH_LIMITER: allow,
  VERSION: { id: "test", tag: "test", timestamp: "0" },
});

const issuer = await fakeIssuer(PROVIDER);

export const { signToken } = issuer;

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

// Fresh stores and a fresh IdP per call. `slow` can delay the calls to the IdP. Which of the issuers
// the app takes is a setting: AUTH_PROVIDERS.
export const testApp = (
  sessions?: Layer.Layer<SessionStore>,
  slow: (fetcher: IdpFetcher) => IdpFetcher = (fetcher) => fetcher,
  issuers: readonly [FakeIssuer, ...FakeIssuer[]] = [issuer],
) => {
  const idp = issuers[0].open();

  const others = issuers.slice(1).map((other) => [other.provider.issuer, other.open()] as const);

  const idps = new Map([[issuers[0].provider.issuer, idp], ...others]);
  const fetcher = slow(fetcherOf(idps));
  // As in production: one for each issuer, which remembers what it learned.
  const providers = new Map<string, IdentityProvider>();

  const dependencies: AppDependencies = {
    services: memoryServices(sessions),
    signIn: {
      resolveKey: keysOf(issuers),
      identityProvider: (env) => {
        const [{ issuer: at }] = env.providers;
        const provider = providers.get(at) ?? oidcProvider(env, fetcher);

        providers.set(at, provider);

        return provider;
      },
    },
    botCheck: null,
    email: null,
    wakeJobs: null,
    tracing: null,
    callerAddress: (request) => request.headers.get("x-test-address") ?? undefined,
  };

  return { dependencies, idp, idps };
};

export const testDependencies = (sessions?: Layer.Layer<SessionStore>): AppDependencies =>
  testApp(sessions).dependencies;
