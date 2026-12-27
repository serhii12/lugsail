import { afterEach, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { SESSION } from "../support/cookies.ts";
import { jsonOf } from "../support/http.ts";
import { PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const openAt = (issuer: string) => {
  const { dependencies, idp } = testApp();

  return requestsTo(createApp(dependencies), idp, {
    AUTH_PROVIDERS: JSON.stringify([{ ...PROVIDER, issuer }]),
  });
};

it("gives a person one user in the browser and with a token, and never the ID of the provider", async () => {
  const { send, signIn, idOf } = openAt(PROVIDER.issuer);
  const { jar } = await signIn("person|ana");
  const me = await send("/api/v1/me", { headers: { cookie: jar.header() } });
  const { userId } = await jsonOf<{ userId: string }>(me);

  expect(await idOf("person|ana")).toBe(userId);
  expect(userId).not.toContain("ana");
  expect(await idOf("person|raj")).not.toBe(userId);
});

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
  const { signIn, idOf } = openAt(PROVIDER.issuer);
  const { answer } = await signIn(subject);

  expect(answer.headers.get("location")).toBe("/signin?error=failed");
  expect(await idOf(subject)).toBeUndefined();
});
