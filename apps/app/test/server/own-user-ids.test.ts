import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { SignInProvider } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { SESSION } from "../support/cookies.ts";
import { fakeIssuer, PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { signToken, testApp } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const first = await fakeIssuer(PROVIDER);

const openAt = (issuer: string) => {
  const { dependencies, idp } = testApp();

  return requestsTo(createApp(dependencies), idp, {
    AUTH_PROVIDERS: JSON.stringify([{ ...PROVIDER, issuer }]),
  });
};

it.each([
  ["with a last slash", "https://idp.test/"],
  ["with no last slash", "https://idp.test"],
  ["with a path", "https://idp.test/login"],
])(
  "gives a person one user in the browser and with a token, at an issuer %s",
  async (_case, issuer) => {
    const provider = { ...PROVIDER, issuer };
    const at = await fakeIssuer(provider);
    const { dependencies, idp } = testApp(undefined, undefined, [at]);
    const settings = { AUTH_PROVIDERS: JSON.stringify([provider]) };

    const { signIn, whoIs, idOf } = requestsTo(
      createApp(dependencies),
      idp,
      settings,
      at.signToken,
    );

    const { jar } = await signIn("person|ana");
    const ana = await whoIs({ cookie: jar.header() });

    expect(await idOf("person|ana")).toBe(ana);
    expect(ana).not.toContain("ana");

    const raj = await idOf("person|raj");

    expect(raj).not.toBe(ana);
    expect(await idOf("person|raj")).toBe(raj);
  },
);

it("fails the sign-in when the settings leave out the last slash of the issuer", async () => {
  const { signIn } = openAt(PROVIDER.issuer.replace(/\/$/u, ""));
  const events = captureEvents();
  const { answer, jar } = await signIn("person|ana");

  expect(answer.headers.get("location")).toBe("/signin?error=failed");
  expect(jar.has(SESSION)).toBe(false);
  expect(events.last()).toMatchObject({ auth_step: "callback", auth_error: "issuer" });
});

it.each([
  ["a control character", "person\u0000ana"],
  ["another alphabet", "persona-ñ"],
  ["256 characters", "a".repeat(256)],
])("refuses a person whose ID at the provider has %s", async (_case, subject) => {
  const { send, signIn } = openAt(PROVIDER.issuer);
  const events = captureEvents();
  const { answer, jar } = await signIn(subject);

  expect(answer.headers.get("location")).toBe("/signin?error=failed");
  expect(jar.has(SESSION)).toBe(false);

  const headers = { authorization: `Bearer ${await signToken(subject)}` };

  expect((await send("/api/v1/me", { headers })).status).toBe(401);
  expect(events.last()).toMatchObject({ auth_error: "claims" });
});

const list = (...providers: ReadonlyArray<SignInProvider>) => ({
  AUTH_PROVIDERS: JSON.stringify(providers),
});

const openBoth = async (registration: SignInProvider["registration"]) => {
  const other = await fakeIssuer({
    ...PROVIDER,
    issuer: "https://quay.test/",
    jwksUrl: "https://quay.test/jwks",
    registration,
  });

  const { dependencies, idp, idps } = testApp(undefined, undefined, [first, other]);
  const app = createApp(dependencies);
  const otherIdp = idps.get(other.provider.issuer);

  if (otherIdp === undefined) {
    throw new Error("The second issuer is not open");
  }

  return {
    atFirst: requestsTo(app, idp, list(PROVIDER, other.provider), first.signToken),
    atOther: requestsTo(app, otherIdp, list(other.provider, PROVIDER), other.signToken),
    signToken: other.signToken,
  };
};

describe("a person whose ID at the provider looks like one of ours", () => {
  it("gets an ID of their own, at each provider and on both ways in", async () => {
    const { atFirst, atOther } = await openBoth("open");
    // The worst case: it is the ID of someone else here.
    const victim = await atFirst.idOf("person|ana");
    const ids = [await atFirst.idOf(victim), await atOther.idOf(victim)];
    const { jar } = await atOther.signIn(victim);

    expect(new Set([victim, ...ids]).size).toBe(3);
    expect(await atOther.whoIs({ cookie: jar.header() })).toBe(ids[1]);
  });

  it("is nobody at a provider that lets in only linked people", async () => {
    const { atFirst, atOther, signToken: signAtOther } = await openBoth("linked");
    const victim = await atFirst.idOf("person|ana");
    const headers = { authorization: `Bearer ${await signAtOther(victim)}` };
    const { answer, jar } = await atOther.signIn(victim);

    expect((await atOther.send("/api/v1/me", { headers })).status).toBe(401);
    expect(answer.headers.get("location")).toBe("/signin?error=failed");
    expect(jar.has(SESSION)).toBe(false);
  });
});
