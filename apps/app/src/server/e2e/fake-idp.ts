// Local modes and tests only: a fake OpenID Provider. Never part of the production server.
//
// It does what a real IdP does in the code flow: discovery, JWKS, an authorize page, and a
// token endpoint that checks client auth, the code, the redirect URI and the PKCE
// verifier, then returns an ES256 ID token. The real oauth4webapi client talks to it.
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

import type { FetchInit } from "../app/oidc.ts";
import { sha256Base64Url } from "../foundation/crypto.ts";

export interface FakeIdpOptions {
  readonly issuer: string;
  // Where the browser goes to sign in. The other endpoints are reached only by the server.
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

interface Grant {
  readonly subject: string;
  readonly nonce: string;
  readonly challenge: string;
  readonly redirectUri: string;
}

const KEY_ID = "fake-idp-key";

// RFC 6749 2.3.1: the ID and secret are form-encoded, then joined and base64-encoded.
const formDecode = (value: string): string => decodeURIComponent(value.replaceAll("+", " "));

export const createFakeIdp = (options: FakeIdpOptions) => {
  const grants = new Map<string, Grant>();
  const keys = generateKeyPair("ES256");

  const isClient = (header: string | undefined): boolean => {
    if (header?.startsWith("Basic ") !== true) {
      return false;
    }

    const [id = "", secret = ""] = atob(header.slice("Basic ".length)).split(":");

    return formDecode(id) === options.clientId && formDecode(secret) === options.clientSecret;
  };

  // The user signs in and approves. Returns the redirect back to the app.
  const approve = (authorizationUrl: URL, subject: string): URL => {
    const query = authorizationUrl.searchParams;
    const code = crypto.randomUUID();

    grants.set(code, {
      subject,
      nonce: query.get("nonce") ?? "",
      challenge: query.get("code_challenge") ?? "",
      redirectUri: query.get("redirect_uri") ?? "",
    });

    const back = new URL(query.get("redirect_uri") ?? "");

    back.searchParams.set("code", code);
    back.searchParams.set("state", query.get("state") ?? "");
    back.searchParams.set("iss", options.issuer);

    return back;
  };

  const app = new Hono()
    .get("/.well-known/openid-configuration", (c) =>
      c.json({
        issuer: options.issuer,
        authorization_endpoint: options.authorizationEndpoint,
        token_endpoint: `${options.issuer}token`,
        jwks_uri: `${options.issuer}jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["ES256"],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
      }),
    )
    .get("/jwks", async (c) => {
      const jwk = await exportJWK((await keys).publicKey);

      return c.json({ keys: [{ ...jwk, kid: KEY_ID, alg: "ES256", use: "sig" }] });
    })
    // The sign-in page. It approves at once, as the user that `login_hint` names.
    .get("/authorize", (c) =>
      c.redirect(approve(new URL(c.req.url), c.req.query("login_hint") ?? "e2e-user").href, 302),
    )
    .post("/token", async (c) => {
      if (!isClient(c.req.header("authorization"))) {
        return c.json({ error: "invalid_client" }, 401);
      }

      const form = new URLSearchParams(await c.req.text());
      const code = form.get("code") ?? "";
      const grant = grants.get(code);

      // Codes are single use, like at a real IdP.
      grants.delete(code);

      const verifierMatches =
        grant !== undefined &&
        (await sha256Base64Url(form.get("code_verifier") ?? "")) === grant.challenge;

      if (
        grant === undefined ||
        !verifierMatches ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("redirect_uri") !== grant.redirectUri
      ) {
        return c.json({ error: "invalid_grant" }, 400);
      }

      const idToken = await new SignJWT({ nonce: grant.nonce })
        .setProtectedHeader({ alg: "ES256", kid: KEY_ID })
        .setIssuer(options.issuer)
        .setAudience(options.clientId)
        .setSubject(grant.subject)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign((await keys).privateKey);

      return c.json({
        access_token: "opaque-access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    });

  return {
    app,
    approve,
    // The server's OIDC client calls the IdP through this. No network.
    fetcher: async (url: string, init: FetchInit) =>
      app.request(new URL(url).pathname + new URL(url).search, {
        method: init.method,
        headers: init.headers,
        body: init.body ?? null,
      }),
  };
};
