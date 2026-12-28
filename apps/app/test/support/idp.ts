// Fake issuers for in-process tests. Same implementation as the e2e mode uses.
import { Redacted, type Schema } from "effect";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import type { SignInProvider } from "../../settings.ts";
import type { KeyResolver } from "../../src/server/app/middleware/authenticate.ts";
import type { Fetcher } from "../../src/server/app/oidc.ts";
import { createFakeIdp } from "../../src/server/e2e/fake-idp.ts";

export const CLIENT_SECRET = "test-client-secret";

export const PROVIDER: SignInProvider = {
  issuer: "https://idp.test/",
  jwksUrl: "https://idp.test/jwks",
  audience: "lugsail-api",
  clientId: "lugsail",
  idTokenAlgorithm: "ES256",
  registration: "open",
  scopes: { read: "read", write: "write" },
};

export const CLIENT = "harbor-cli";

interface TokenChanges {
  readonly issuer?: string;
  readonly audience?: string | string[];
  // Null for a token that never ends.
  readonly expiresIn?: string | null;
  // Over the client and the scopes that a token has here. With undefined, the token lacks the claim.
  readonly claims?: Readonly<Record<string, Schema.Json | undefined>>;
}

// Its keys stay the same, so that its tokens work in every app of a test file.
export const fakeIssuer = async (provider: SignInProvider) => {
  const alg = provider.idTokenAlgorithm;
  const keys = await generateKeyPair(alg);
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), alg }] });

  return {
    provider,
    jwks,
    // An access token for the API, of software that may read and write.
    signToken: (
      subject: string,
      { issuer, audience, expiresIn = "5m", claims = {} }: TokenChanges = {},
    ) => {
      const scope = provider.scopes === null ? undefined : Object.values(provider.scopes).join(" ");

      const token = new SignJWT({ client_id: CLIENT, scope, ...claims })
        .setProtectedHeader({ alg })
        .setSubject(subject)
        .setIssuer(issuer ?? provider.issuer)
        .setAudience(audience ?? provider.audience)
        .setIssuedAt();

      return (expiresIn === null ? token : token.setExpirationTime(expiresIn)).sign(
        keys.privateKey,
      );
    },
    // The sign-in pages, with no sign-in under way.
    open: () =>
      createFakeIdp({
        provider,
        authorizationEndpoint: new URL("/authorize", provider.issuer).href,
        clientSecret: Redacted.make(CLIENT_SECRET),
        keys: Promise.resolve(keys),
      }),
  };
};

export type FakeIssuer = Awaited<ReturnType<typeof fakeIssuer>>;

export const keysOf =
  (issuers: ReadonlyArray<FakeIssuer>): KeyResolver =>
  ({ jwksUrl }) => {
    const found = issuers.find(({ provider }) => provider.jwksUrl === jwksUrl);

    if (found === undefined) {
      throw new Error(`No fake issuer has its keys at ${jwksUrl}`);
    }

    return found.jwks;
  };

type OpenIdp = ReturnType<FakeIssuer["open"]>;

// Sends each call of the server to the issuer whose address it has.
export const fetcherOf =
  (idps: ReadonlyMap<string, OpenIdp>): Fetcher =>
  (url, init) => {
    const found = [...idps].find(([issuer]) => url.startsWith(issuer));

    return found === undefined
      ? Promise.reject(new Error(`No fake issuer is at ${url}`))
      : found[1].fetcher(url, init);
  };
