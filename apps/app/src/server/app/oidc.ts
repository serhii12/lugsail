// app: the OpenID Connect client. Authorization code flow with PKCE (S256), state and nonce.
//
// oauth4webapi does the protocol checks: issuer, audience, expiry, nonce, state, the
// response shape. The ID token comes straight from the token endpoint over TLS, which OIDC
// Core 3.1.3.7 accepts. Its signature is also checked against the IdP's keys.
import { Option, Redacted, Schema } from "effect";
import * as oauth from "oauth4webapi";

import { Identity } from "../business/auth/auth.ts";
import type { LoginAttempt } from "../business/auth/auth.ts";
import type { SignInEnv } from "./sign-in-env.ts";

type LoginOutcome =
  | { readonly ok: true; readonly identity: Identity }
  | { readonly ok: false; readonly reason: string };

export interface IdentityProvider {
  // The signal ends the calls to the provider at the request deadline.
  readonly authorizationUrl: (attempt: LoginAttempt, signal: AbortSignal) => Promise<URL>;
  readonly completeLogin: (
    callbackUrl: URL,
    attempt: LoginAttempt,
    signal: AbortSignal,
  ) => Promise<LoginOutcome>;
}

const decodeIdentity = Schema.decodeUnknownOption(Identity);

const reasonOf = (error: Error): string =>
  error instanceof oauth.OperationProcessingError ? (error.code ?? error.name) : error.name;

// The requests oauth4webapi makes. Tests point this at an in-process IdP.
export interface FetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: BodyInit | undefined;
  readonly redirect: "manual";
  readonly signal?: AbortSignal | undefined;
}

export type Fetcher = (url: string, init: FetchInit) => Promise<Response>;

export const platformFetch: Fetcher = (url, init) =>
  fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body ?? null,
    redirect: init.redirect,
    signal: init.signal ?? null,
  });

// Every IdP request gets its own 5 second timeout. Tests point the fetcher at a fake IdP.
const httpOptions = (fetcher: Fetcher, limit: AbortSignal) => ({
  [oauth.customFetch]: (url: string, init: FetchInit) => fetcher(url, init),
  signal: () => AbortSignal.any([limit, AbortSignal.timeout(5_000)]),
});

interface OidcClient {
  readonly issuer: string;
  readonly redirectUri: string;
  readonly client: oauth.Client;
  readonly clientAuth: oauth.ClientAuth;
  readonly fetcher: Fetcher;
  readonly discover: (signal: AbortSignal) => Promise<oauth.AuthorizationServer>;
}

const createOidcClient = (
  { providers: [provider], clientSecret, appOrigin }: SignInEnv,
  fetcher: Fetcher,
): OidcClient => {
  const issuer = new URL(provider.issuer);
  let known: oauth.AuthorizationServer | undefined;

  // Never share the promise between requests. A host can drop the calls of a request whose caller
  // went away, and then the promise never settles for the others either.
  const discover = async (signal: AbortSignal): Promise<oauth.AuthorizationServer> => {
    if (known === undefined) {
      const response = await oauth.discoveryRequest(issuer, httpOptions(fetcher, signal));

      known = await oauth.processDiscoveryResponse(issuer, response);
    }

    return known;
  };

  return {
    issuer: provider.issuer,
    redirectUri: new URL("/auth/callback", appOrigin).href,
    client: {
      client_id: provider.clientId,
      id_token_signed_response_alg: provider.idTokenAlgorithm,
    },
    clientAuth: oauth.ClientSecretBasic(Redacted.value(clientSecret)),
    fetcher,
    discover,
  };
};

const authorizationUrl = async (
  oidc: OidcClient,
  attempt: LoginAttempt,
  signal: AbortSignal,
): Promise<URL> => {
  const as = await oidc.discover(signal);
  const url = new URL(as.authorization_endpoint ?? "");

  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", oidc.client.client_id);
  url.searchParams.set("redirect_uri", oidc.redirectUri);
  url.searchParams.set("scope", "openid");
  url.searchParams.set("state", attempt.state);
  url.searchParams.set("nonce", attempt.nonce);
  url.searchParams.set(
    "code_challenge",
    await oauth.calculatePKCECodeChallenge(attempt.codeVerifier),
  );
  url.searchParams.set("code_challenge_method", "S256");

  return url;
};

const completeLogin = async (
  oidc: OidcClient,
  callbackUrl: URL,
  attempt: LoginAttempt,
  signal: AbortSignal,
): Promise<LoginOutcome> => {
  const http = httpOptions(oidc.fetcher, signal);

  try {
    const as = await oidc.discover(signal);
    const parameters = oauth.validateAuthResponse(as, oidc.client, callbackUrl, attempt.state);

    const response = await oauth.authorizationCodeGrantRequest(
      as,
      oidc.client,
      oidc.clientAuth,
      parameters,
      oidc.redirectUri,
      attempt.codeVerifier,
      http,
    );

    const result = await oauth.processAuthorizationCodeResponse(as, oidc.client, response, {
      expectedNonce: attempt.nonce,
      requireIdToken: true,
    });

    // The ID token came straight from the token endpoint over TLS, so its signature
    // check is optional per the oauth4webapi docs. It is kept for defense in depth.
    await oauth.validateApplicationLevelSignature(as, response, http);

    const claims = oauth.getValidatedIdTokenClaims(result);

    // The discovery takes an issuer with another last slash, and the check of an access token does not.
    // Without this, one person could be two users.
    if (claims?.iss !== oidc.issuer) {
      return { ok: false, reason: "issuer" };
    }

    const identity = decodeIdentity({ issuer: oidc.issuer, subject: claims.sub });

    return Option.isSome(identity)
      ? { ok: true, identity: identity.value }
      : { ok: false, reason: "claims" };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? reasonOf(error) : "unknown" };
  }
};

// Signs in at the first provider.
export const oidcProvider = (
  env: SignInEnv,
  fetcher: Fetcher = platformFetch,
): IdentityProvider => {
  const oidc = createOidcClient(env, fetcher);

  return {
    authorizationUrl: (attempt, signal) => authorizationUrl(oidc, attempt, signal),
    completeLogin: (callbackUrl, attempt, signal) =>
      completeLogin(oidc, callbackUrl, attempt, signal),
  };
};

// Production wiring: one provider per isolate, built from the server's bindings.
let cached: { readonly key: string; readonly provider: IdentityProvider } | undefined;

export const envIdentityProvider = (env: SignInEnv): IdentityProvider => {
  const [{ issuer, clientId }] = env.providers;
  const key = `${issuer}|${clientId}|${env.appOrigin}`;

  if (cached?.key !== key) {
    cached = { key, provider: oidcProvider(env) };
  }

  return cached.provider;
};
