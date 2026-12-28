import { describe, expect, it } from "vite-plus/test";

import type { SignInProvider } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { SESSION } from "../support/cookies.ts";
import { jsonOf } from "../support/http.ts";
import { fakeIssuer } from "../support/idp.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

const openFor = async (provider: SignInProvider, signsAs = provider.idTokenAlgorithm) => {
  const issuer = await fakeIssuer({ ...provider, idTokenAlgorithm: signsAs });
  const { dependencies, idp } = testApp(undefined, undefined, [issuer]);
  const settings = { AUTH_PROVIDERS: JSON.stringify([provider]) };

  return { ...requestsTo(createApp(dependencies), idp, settings, issuer.signToken), issuer };
};

// What each sign-in provider of the settings must be able to do, against a fake issuer made from it.
export const signInContract = (name: string, given: SignInProvider) =>
  describe(`sign-in at ${name}`, () => {
    const provider: SignInProvider = { ...given, registration: "open" };

    it("signs a person in, and knows them by a token too", async () => {
      const { send, signIn, idOf } = await openFor(provider);
      const { answer, jar } = await signIn("person|ana");
      const me = await send("/api/v1/me", { headers: { cookie: jar.header() } });

      expect(answer.headers.get("location")).toBe("/");
      expect(await jsonOf(me)).toEqual({ userId: await idOf("person|ana"), agent: null });
    });

    it("refuses an ID token as an access token", async () => {
      const { send, issuer } = await openFor(provider);
      const token = await issuer.signToken("person|ana", { audience: provider.clientId });
      const headers = { authorization: `Bearer ${token}` };

      expect((await send("/api/v1/me", { headers })).status).toBe(401);
    });

    it("refuses an ID token with another algorithm than the settings say", async () => {
      const other = provider.idTokenAlgorithm === "ES256" ? "RS256" : "ES256";
      const { signIn } = await openFor(provider, other);
      const { answer, jar } = await signIn("person|ana");

      expect(answer.headers.get("location")).toBe("/signin?error=failed");
      expect(jar.has(SESSION)).toBe(false);
    });
  });
