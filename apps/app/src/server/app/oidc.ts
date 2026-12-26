// app: the OpenID Connect client. Authorization code flow with PKCE (S256), state and nonce.
//
// oauth4webapi does the protocol checks: issuer, audience, expiry, nonce, state, the
// response shape. The ID token comes straight from the token endpoint over TLS, which OIDC
// Core 3.1.3.7 accepts. Its signature is also checked against the IdP's keys.
import { Option, Redacted, Schema } from "effect";
import * as oauth from "oauth4webapi";

import { Principal } from "../business/auth/auth.ts";
import type { LoginAttempt } from "../business/auth/auth.ts";
import type { SignInEnv } from "./sign-in-env.ts";

export interface OidcConfig {
  readonly issuer: URL;
  readonly clientId: string;
  // Redacted: printing or logging the config shows <redacted>, never the secret.
  readonly clientSecret: Redacted.Redacted;
  readonly redirectUri: string;
  readonly idTokenAlgorithm: string;
}

type LoginOutcome =
  | { readonly ok: true; readonly principal: Principal }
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

const decodePrincipal = Schema.decodeUnknownOption(Principal);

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
  readonly config: OidcConfig;
  readonly client: oauth.Client;
  readonly clientAuth: oauth.ClientAuth;
  readonly fetcher: Fetcher;
  readonly discover: (signal: AbortSignal) => Promise<oauth.AuthorizationServer>;
}

const createOidcClient = (config: OidcConfig, fetcher: Fetcher): OidcClient => {
  let known: oauth.AuthorizationServer | undefined;

  // Never share the promise between requests. Workers can drop the calls of a request whose caller
  // went away, and then the promise never settles for the others either.
  const discover = async (signal: AbortSignal): Promise<oauth.AuthorizationServer> => {
    if (known === undefined) {
      const response = await oauth.discoveryRequest(config.issuer, httpOptions(fetcher, signal));

      known = await oauth.processDiscoveryResponse(config.issuer, response);
    }

    return known;
  };

  return {
    config,
    client: { client_id: config.clientId, id_token_signed_response_alg: config.idTokenAlgorithm },
    clientAuth: oauth.ClientSecretBasic(Redacted.value(config.clientSecret)),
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
  url.searchParams.set("client_id", oidc.config.clientId);
  url.searchParams.set("redirect_uri", oidc.config.redirectUri);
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
      oidc.config.redirectUri,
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

    const principal = decodePrincipal({ userId: claims?.sub });

    return Option.isSome(principal)
      ? { ok: true, principal: principal.value }
      : { ok: false, reason: "claims" };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? reasonOf(error) : "unknown" };
  }
};

export const oidcProvider = (
  config: OidcConfig,
  fetcher: Fetcher = platformFetch,
): IdentityProvider => {
  const oidc = createOidcClient(config, fetcher);

  return {
    authorizationUrl: (attempt, signal) => authorizationUrl(oidc, attempt, signal),
    completeLogin: (callbackUrl, attempt, signal) =>
      completeLogin(oidc, callbackUrl, attempt, signal),
  };
};

// Production wiring: one provider per isolate, built from the Worker's bindings.
let cached: { readonly key: string; readonly provider: IdentityProvider } | undefined;

export const envIdentityProvider = (env: SignInEnv): IdentityProvider => {
  const key = `${env.AUTH_ISSUER}|${env.AUTH_CLIENT_ID}|${env.APP_ORIGIN}`;

  if (cached?.key !== key) {
    cached = {
      key,
      provider: oidcProvider({
        issuer: new URL(env.AUTH_ISSUER),
        clientId: env.AUTH_CLIENT_ID,
        clientSecret: Redacted.make(env.AUTH_CLIENT_SECRET),
        redirectUri: new URL("/auth/callback", env.APP_ORIGIN).href,
        idTokenAlgorithm: env.AUTH_ID_TOKEN_ALG,
      }),
    };
  }

  return cached.provider;
};
