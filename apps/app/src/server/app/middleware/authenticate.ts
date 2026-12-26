// app: who is calling. Two ways in, one Principal out:
// - API clients send an access token from your identity provider (RFC 8725).
// - Browsers send the session cookie set by /auth/callback. Unsafe methods must come
//   from this origin (CSRF).
//
// Pinned algorithms, required issuer, audience and expiry, keys from your own JWKS URL.
// The token's own header never chooses the algorithm or the key source.
import { Option, Schema } from "effect";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { createRemoteJWKSet, errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";

import { Principal } from "../../business/auth/principal.ts";
import { resolveSession } from "../../business/auth/session.ts";
import { isSafeMethod, isSameOriginRequest, SESSION_COOKIE } from "../browser.ts";
import type { AppEnv } from "../env.ts";
import { problems } from "../problem.ts";
import { type LayerFactory, runEffect } from "../run-effect.ts";

export type KeyResolver = (env: Env) => JWTVerifyGetKey;

const ALGORITHMS = ["ES256", "RS256"];

const jwksByUrl = new Map<string, JWTVerifyGetKey>();

// Caches the key set per isolate. A short fetch timeout keeps a slow IdP from stalling requests.
export const remoteKeyResolver: KeyResolver = (env) => {
  const cached = jwksByUrl.get(env.AUTH_JWKS_URL);

  if (cached !== undefined) {
    return cached;
  }

  const resolver = createRemoteJWKSet(new URL(env.AUTH_JWKS_URL), {
    timeoutDuration: 3_000,
  });

  jwksByUrl.set(env.AUTH_JWKS_URL, resolver);

  return resolver;
};

const decodePrincipal = Schema.decodeUnknownOption(Principal);

const reasonOf = (error: Error): string =>
  error instanceof errors.JOSEError ? error.code : "invalid";

type Verification =
  | { readonly ok: true; readonly payload: JWTPayload }
  | { readonly ok: false; readonly reason: string };

const verify = (token: string, env: Env, resolveKey: KeyResolver): Promise<Verification> =>
  jwtVerify(token, resolveKey(env), {
    algorithms: ALGORITHMS,
    issuer: env.AUTH_ISSUER,
    audience: env.AUTH_AUDIENCE,
    requiredClaims: ["sub", "exp"],
    clockTolerance: 30,
  }).then(
    (result): Verification => ({ ok: true, payload: result.payload }),
    (error: Error): Verification => ({ ok: false, reason: reasonOf(error) }),
  );

// An ID token's audience is the client ID. It proves a sign-in to this app, not access to
// the API, so it is refused even when its signature is valid.
const isIdTokenAudience = (payload: JWTPayload, clientId: string): boolean =>
  [payload.aud ?? []].flat().includes(clientId);

const fromBearer = async (c: Context<AppEnv>, header: string, resolveKey: KeyResolver) => {
  if (!header.startsWith("Bearer ")) {
    return { ok: false, reason: "scheme" } as const;
  }

  const verified = await verify(header.slice("Bearer ".length), c.env, resolveKey);

  if (!verified.ok) {
    return verified;
  }

  if (isIdTokenAudience(verified.payload, c.env.AUTH_CLIENT_ID)) {
    return { ok: false, reason: "id_token" } as const;
  }

  const principal = decodePrincipal({ userId: verified.payload.sub });

  return Option.isSome(principal)
    ? ({ ok: true, principal: principal.value } as const)
    : ({ ok: false, reason: "claims" } as const);
};

export const authenticate =
  (resolveKey: KeyResolver, layers: LayerFactory): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const header = c.req.header("authorization");

    if (header !== undefined) {
      const result = await fromBearer(c, header, resolveKey);

      if (!result.ok) {
        // The reason goes to the log only. The client always gets the same 401.
        c.var.event.set("auth_error", result.reason);

        return problems.unauthenticated(c);
      }

      c.set("principal", result.principal);
      c.var.event.set("auth_method", "bearer");
      c.var.event.set("user_id", result.principal.userId);

      return next();
    }

    const token = getCookie(c, SESSION_COOKIE, "host");

    if (token === undefined) {
      c.var.event.set("auth_error", "missing");

      return problems.unauthenticated(c);
    }

    // Before the session lookup: resolving a session also extends it.
    if (!isSafeMethod(c) && !isSameOriginRequest(c)) {
      c.var.event.set("auth_error", "cross_site");

      return problems.forbidden(c);
    }

    const principal = await runEffect(c, layers, resolveSession(token));

    if (Option.isNone(principal)) {
      c.var.event.set("auth_error", "session");

      return problems.unauthenticated(c);
    }

    c.set("principal", principal.value);
    c.var.event.set("auth_method", "session");
    c.var.event.set("user_id", principal.value.userId);

    return next();
  };
