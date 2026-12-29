import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { SIGN_IN } from "../settings.ts";
import { userIdOf } from "./user-id.ts";

test.skip(SIGN_IN === null, "Sign-in is off");

const startSignIn = async (context: BrowserContext, user: string): Promise<string> => {
  const login = await context.request.get("/auth/login?returnTo=/home", { maxRedirects: 0 });
  const idp = new URL(login.headers()["location"] ?? "");

  idp.searchParams.set("login_hint", user);

  return idp.href;
};

const homeOf = async (page: Page): Promise<string> => {
  await expect(page).toHaveURL("/home");

  const userId = await userIdOf(page);

  await expect(page.getByRole("banner")).toContainText(userId);
  await expect(page.getByText(/olga|adam/u)).toHaveCount(0);

  return userId;
};

// One flow and not two, because /auth takes 20 requests a minute from all tests together.
test("finishes two sign-ins that were open at once, then tells the old tab about the new user", async ({
  context,
}) => {
  const [old, other] = [await context.newPage(), await context.newPage()];
  const olga = await startSignIn(context, "olga");
  const adam = await startSignIn(context, "adam");

  await old.goto(olga);

  const olgaId = await homeOf(old);

  await other.goto(adam);

  const adamId = await homeOf(other);

  expect(adamId).not.toBe(olgaId);

  // Headless tabs are always visible, so no real event comes.
  await old.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );

  await expect(old.getByRole("heading", { level: 1 })).toHaveText("Someone else signed in");
  await expect(old.getByText(new RegExp(`${olgaId}|${adamId}|olga|adam`, "u"))).toHaveCount(0);

  await old.getByRole("button", { name: "Reload the page" }).click();
  expect(await homeOf(old)).toBe(adamId);

  await old.goto(await startSignIn(context, "olga"));
  expect(await homeOf(old)).toBe(olgaId);
});
