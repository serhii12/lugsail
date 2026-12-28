import { expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { KeyResolver } from "../../src/server/app/middleware/authenticate.ts";
import { fakeIssuer, keysOf, PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { testApp, testEnv } from "../support/server.ts";

const harbor = await fakeIssuer(PROVIDER);

const quay = await fakeIssuer({
  issuer: "https://quay.test/login",
  jwksUrl: "https://quay.test/login/jwks",
  audience: "quay-api",
  clientId: "quay-web",
  idTokenAlgorithm: "EdDSA",
  registration: "open",
  scopes: { read: "read", write: "write" },
});

// Has a good key at the address of quay, for another algorithm than the settings say.
const quayWithOtherKey = await fakeIssuer({ ...quay.provider, idTokenAlgorithm: "ES256" });

const stranger = await fakeIssuer({ ...PROVIDER, issuer: "https://stranger.test/" });

const { dependencies } = testApp(undefined, undefined, [harbor, quay]);

const callWith = async (token: string, signers = [harbor, quay]) => {
  const askedFor: string[] = [];

  const resolveKey: KeyResolver = (provider) => {
    askedFor.push(provider.issuer);

    return keysOf(signers)(provider);
  };

  const signIn = { identityProvider: () => expect.unreachable(), resolveKey };
  const app = createApp({ ...dependencies, signIn });
  const events = captureEvents();

  const { status } = await app.request(
    "/api/v1/me",
    { headers: { authorization: `Bearer ${token}` } },
    { ...testEnv(), AUTH_PROVIDERS: JSON.stringify([harbor.provider, quay.provider]) },
  );

  return { status, askedFor, reason: events.last()["auth_error"] };
};

it.each([
  ["the first", harbor],
  ["the second", quay],
])("takes a token of %s provider, checked with its own keys only", async (_name, issuer) => {
  expect(await callWith(await issuer.signToken("ana"))).toEqual({
    status: 200,
    askedFor: [issuer.provider.issuer],
    reason: undefined,
  });
});

it.each([
  [
    "that one provider signed in the name of the other",
    () => harbor.signToken("ana", { issuer: quay.provider.issuer, audience: "quay-api" }),
  ],
  [
    "for the audience of the other provider",
    () => quay.signToken("ana", { audience: harbor.provider.audience }),
  ],
  [
    "that is an ID token of the first",
    () => harbor.signToken("ana", { audience: PROVIDER.clientId }),
  ],
  [
    "that is an ID token of the second, also when it names the API",
    () => quay.signToken("ana", { audience: ["quay-api", "quay-web"] }),
  ],
  ["that is too old", () => quay.signToken("ana", { expiresIn: "-5m" })],
  ["that never ends, of the first", () => harbor.signToken("ana", { expiresIn: null })],
  ["that never ends, of the second", () => quay.signToken("ana", { expiresIn: null })],
])("refuses a token %s", async (_name, sign) => {
  expect((await callWith(await sign())).status).toBe(401);
});

it("refuses a token with another algorithm than its provider has, also with a good key", async () => {
  expect(
    await callWith(await quayWithOtherKey.signToken("ana"), [harbor, quayWithOtherKey]),
  ).toEqual({
    status: 401,
    askedFor: [quay.provider.issuer],
    reason: "ERR_JOSE_ALG_NOT_ALLOWED",
  });
});

it.each([
  ["of an unknown issuer", () => stranger.signToken("ana")],
  [
    "of an issuer that is written another way",
    () => quay.signToken("ana", { issuer: "https://quay.test/login/" }),
  ],
  ["that is no token", () => Promise.resolve("not-a-token")],
])("asks nobody for keys for a token %s", async (_name, sign) => {
  expect(await callWith(await sign())).toEqual({ status: 401, askedFor: [], reason: "issuer" });
});
