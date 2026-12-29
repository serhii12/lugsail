import { Redacted } from "effect";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, type GenerateKeyPairResult, SignJWT } from "jose";

import type { SignInProvider } from "../../../settings.ts";
import type { FetchInit } from "../app/oidc.ts";
import { sha256Base64Url } from "../foundation/crypto.ts";

interface FakeIdpOptions {
  readonly provider: Pick<SignInProvider, "issuer" | "clientId" | "idTokenAlgorithm">;
  readonly authorizationEndpoint: string;
  readonly clientSecret: Redacted.Redacted;
  readonly keys?: Promise<GenerateKeyPairResult>;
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

// Local modes and tests only. Never part of the production server.
export const createFakeIdp = ({
  provider: { issuer, clientId, idTokenAlgorithm: alg },
  authorizationEndpoint,
  clientSecret,
  keys = generateKeyPair(alg),
}: FakeIdpOptions) => {
  const grants = new Map<string, Grant>();
  const base = issuer.replace(/\/$/u, "");

  const isClient = (header: string | undefined): boolean => {
    if (header?.startsWith("Basic ") !== true) {
      return false;
    }

    const [id = "", secret = ""] = atob(header.slice("Basic ".length)).split(":");

    return formDecode(id) === clientId && formDecode(secret) === Redacted.value(clientSecret);
  };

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
    back.searchParams.set("iss", issuer);

    return back;
  };

  const app = new Hono()
    .get("/.well-known/openid-configuration", (c) =>
      c.json({
        issuer,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: [alg],
        code_challenge_methods_supported: ["S256"],
        authorization_response_iss_parameter_supported: true,
      }),
    )
    .get("/jwks", async (c) => {
      const jwk = await exportJWK((await keys).publicKey);

      return c.json({ keys: [{ ...jwk, kid: KEY_ID, alg, use: "sig" }] });
    })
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
        .setProtectedHeader({ alg, kid: KEY_ID })
        .setIssuer(issuer)
        .setAudience(clientId)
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
    fetcher: async (url: string, init: FetchInit) =>
      app.request(url.slice(base.length), {
        method: init.method,
        headers: init.headers,
        body: init.body ?? null,
      }),
  };
};
