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

import type { SignIn } from "../../business/action/action.ts";
import { Auth, Principal } from "../../business/auth/auth.ts";
import { isPageOf, isSafeMethod, isSameOriginRequest, SESSION_COOKIE } from "../browser.ts";
import type { AppEnv } from "../env.ts";
import { problems } from "../problem.ts";
import { refuse } from "../refusals.ts";
import { runEffect } from "../run-effect.ts";
import { signInEnv, type SignInEnv } from "../sign-in-env.ts";
import { middleware } from "./known.ts";

export type KeyResolver = (env: SignInEnv) => JWTVerifyGetKey;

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

const verify = (token: string, env: SignInEnv, resolveKey: KeyResolver): Promise<Verification> =>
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

const fromBearer = async (env: SignInEnv, header: string, resolveKey: KeyResolver) => {
  if (!header.startsWith("Bearer ")) {
    return { ok: false, reason: "scheme" } as const;
  }

  const verified = await verify(header.slice("Bearer ".length), env, resolveKey);

  if (!verified.ok) {
    return verified;
  }

  if (isIdTokenAudience(verified.payload, env.AUTH_CLIENT_ID)) {
    return { ok: false, reason: "id_token" } as const;
  }

  const principal = decodePrincipal({ userId: verified.payload.sub });

  return Option.isSome(principal)
    ? ({ ok: true, principal: principal.value } as const)
    : ({ ok: false, reason: "claims" } as const);
};

// `signedInWith` comes from the credential that was checked, never from what the client says.
const signIn = (c: Context<AppEnv>, { userId }: Principal, signedInWith: SignIn): void => {
  c.set("principal", { userId, signedInWith });
  c.var.event.set("auth_method", signedInWith);
  c.var.event.set("user_id", userId);
};

// For a public action, where a good token only spares the caller the check against bots.
export const recognizeToken = (resolveKey: KeyResolver): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const header = c.req.header("authorization");

    if (header !== undefined) {
      const result = await fromBearer(signInEnv(c.env), header, resolveKey);

      if (result.ok) {
        signIn(c, result.principal, "token");
      } else {
        c.var.event.set("auth_error", result.reason);
      }
    }

    return next();
  }, "public");

export const authenticate = (resolveKey: KeyResolver): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const env = signInEnv(c.env);
    const header = c.req.header("authorization");

    if (header !== undefined) {
      const result = await fromBearer(env, header, resolveKey);

      if (!result.ok) {
        // The reason goes to the log only. The client always gets the same 401.
        c.var.event.set("auth_error", result.reason);

        return problems.unauthenticated(c);
      }

      signIn(c, result.principal, "token");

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

    const principal = await runEffect(
      c,
      Auth.use((auth) => auth.resolveSession(token)),
    );

    if (Option.isNone(principal)) {
      c.var.event.set("auth_error", "session");

      return problems.unauthenticated(c);
    }

    const pageUser = c.req.header("x-page-user");

    // A read may leave it out: a page asks who is signed in before it knows.
    if (
      !(isSafeMethod(c) && pageUser === undefined) &&
      !isPageOf(principal.value.userId, pageUser)
    ) {
      return refuse(c, "session-changed");
    }

    signIn(c, principal.value, "session");

    return next();
  }, "signed-in");
