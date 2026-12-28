// app: who is calling. Two ways in, one Principal out:
// - API clients send an access token from your identity provider (RFC 8725).
// - Browsers send the session cookie set by /auth/callback. Unsafe methods must come
//   from this origin (CSRF).
//
// Pinned algorithms, required issuer, audience and expiry. The issuer in a token only picks one of your
// own providers, by its exact text. That provider then sets the keys and the audience.
import { Option, Schema } from "effect";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import {
  createRemoteJWKSet,
  decodeJwt,
  errors,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";

import type { SignInProvider } from "../../../../settings.ts";
import type { Agent, Door } from "../../business/action/action.ts";
import { Auth, Identity, type Principal } from "../../business/auth/auth.ts";
import { agentOf, clientHash } from "../agent.ts";
import { isPageOf, isSafeMethod, isSameOriginRequest, SESSION_COOKIE } from "../browser.ts";
import type { AppEnv } from "../env.ts";
import { problems } from "../problem.ts";
import { refuse } from "../refusals.ts";
import { runEffect } from "../run-effect.ts";
import { mcpAddress } from "../settings-rules.ts";
import { signInEnv, type SignInEnv } from "../sign-in-env.ts";
import { userOf } from "../user-of.ts";
import { middleware } from "./known.ts";

// The keys of one provider, so that no other one can sign for it.
export type KeyResolver = (provider: SignInProvider) => JWTVerifyGetKey;

const jwksByUrl = new Map<string, JWTVerifyGetKey>();

// Caches the key set per isolate. A short fetch timeout keeps a slow IdP from stalling requests.
export const remoteKeyResolver: KeyResolver = ({ jwksUrl }) => {
  const cached = jwksByUrl.get(jwksUrl);

  if (cached !== undefined) {
    return cached;
  }

  const resolver = createRemoteJWKSet(new URL(jwksUrl), {
    timeoutDuration: 3_000,
  });

  jwksByUrl.set(jwksUrl, resolver);

  return resolver;
};

const decodeIdentity = Schema.decodeUnknownOption(Identity);

const reasonOf = (error: Error): string =>
  error instanceof errors.JOSEError ? error.code : "invalid";

type Verification =
  | { readonly ok: true; readonly payload: JWTPayload }
  | { readonly ok: false; readonly reason: string };

// Nothing is verified yet, so this decides only who has to vouch for the token.
const providerOf = (token: string, { providers }: SignInEnv): SignInProvider | undefined => {
  try {
    const { iss } = decodeJwt(token);

    return providers.find(({ issuer }) => issuer === iss);
  } catch {
    return undefined;
  }
};

// Each door has its own audience, unless the settings give the API the address of the MCP door.
const audienceAt = (door: Door, { audience }: SignInProvider, { appOrigin }: SignInEnv): string =>
  door === "mcp" ? mcpAddress(appOrigin) : audience;

const verify = (
  token: string,
  provider: SignInProvider,
  audience: string,
  resolveKey: KeyResolver,
): Promise<Verification> =>
  jwtVerify(token, resolveKey(provider), {
    algorithms: [provider.idTokenAlgorithm],
    issuer: provider.issuer,
    audience,
    requiredClaims: ["sub", "exp"],
    clockTolerance: 30,
  }).then(
    (result): Verification => ({ ok: true, payload: result.payload }),
    (error: Error): Verification => ({ ok: false, reason: reasonOf(error) }),
  );

// An ID token's audience is the client ID. It proves a sign-in to this app, not access to
// the API or the MCP door, so it is refused even when its signature is valid.
const isIdTokenAudience = (payload: JWTPayload, clientId: string): boolean =>
  [payload.aud ?? []].flat().includes(clientId);

const fromBearer = async (
  c: Context<AppEnv>,
  header: string,
  resolveKey: KeyResolver,
  door: Door,
) => {
  const env = signInEnv(c.env);

  if (!header.startsWith("Bearer ")) {
    return { ok: false, reason: "scheme" } as const;
  }

  const token = header.slice("Bearer ".length);
  const provider = providerOf(token, env);

  if (provider === undefined) {
    return { ok: false, reason: "issuer" } as const;
  }

  const verified = await verify(token, provider, audienceAt(door, provider, env), resolveKey);

  if (!verified.ok) {
    return verified;
  }

  if (isIdTokenAudience(verified.payload, provider.clientId)) {
    return { ok: false, reason: "id_token" } as const;
  }

  const identity = decodeIdentity({ issuer: provider.issuer, subject: verified.payload.sub });

  const agent = agentOf(verified.payload, provider);

  // Before userOf, which can make a user.
  if (Option.isNone(identity) || Option.isNone(agent)) {
    return { ok: false, reason: "claims" } as const;
  }

  const user = await userOf(c, env, identity.value);

  if (Option.isNone(user)) {
    return { ok: false, reason: "not-linked" } as const;
  }

  c.set("tokenScopes", provider.scopes);

  return { ok: true, principal: { userId: user.value }, agent: agent.value } as const;
};

// `agent` comes from the credential that was checked, never from what the client says.
const signIn = async (
  c: Context<AppEnv>,
  { userId }: Principal,
  agent: Agent | null,
): Promise<void> => {
  const clientId = agent?.clientId ?? null;

  c.set("principal", { userId, agent });
  c.var.event.set("auth_method", agent === null ? "session" : "token");
  c.var.event.set("user_id", userId);

  if (clientId !== null) {
    c.var.event.set("agent_client", await clientHash(clientId));
  }
};

// Signs in the caller by the token in the Authorization header, for either door. It reads nothing else of
// the request, so a cookie never counts. The reason for a refusal goes to the log only.
export const acceptBearer = async (
  c: Context<AppEnv>,
  resolveKey: KeyResolver,
  door: Door,
): Promise<"none" | "accepted" | "refused"> => {
  const header = c.req.header("authorization");

  if (header === undefined) {
    return "none";
  }

  const result = await fromBearer(c, header, resolveKey, door);

  if (!result.ok) {
    c.var.event.set("auth_error", result.reason);

    return "refused";
  }

  await signIn(c, result.principal, result.agent);

  return "accepted";
};

// For a public action, where a good token only spares the caller the check against bots.
export const recognizeToken = (resolveKey: KeyResolver): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    await acceptBearer(c, resolveKey, "http");

    return next();
  }, "public");

export const authenticate = (resolveKey: KeyResolver): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    const bearer = await acceptBearer(c, resolveKey, "http");

    if (bearer === "refused") {
      return problems.unauthenticated(c);
    }

    if (bearer === "accepted") {
      return next();
    }

    // Half of the settings lets nobody in, also not with a session of before.
    signInEnv(c.env);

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

    await signIn(c, principal.value, null);

    return next();
  }, "signed-in");
