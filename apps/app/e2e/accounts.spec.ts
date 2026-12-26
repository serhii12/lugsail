// More than one tab, and more than one person, in one browser.
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { SIGN_IN } from "../settings.ts";

test.skip(SIGN_IN === null, "Sign-in is off");

// Where the IdP asks this user to sign in. The attempt is open until a tab goes there.
const startSignIn = async (context: BrowserContext, user: string): Promise<string> => {
  const login = await context.request.get("/auth/login?returnTo=/home", { maxRedirects: 0 });
  const idp = new URL(login.headers()["location"] ?? "");

  idp.searchParams.set("login_hint", user);

  return idp.href;
};

const expectHomeOf = async (page: Page, user: string) => {
  await expect(page).toHaveURL("/home");
  await expect(page.getByRole("banner")).toContainText(user);
};

// One flow and not two, because /auth takes 20 requests a minute from all tests together.
test("finishes two sign-ins that were open at once, then tells the old tab about the new user", async ({
  context,
}) => {
  const [old, other] = [await context.newPage(), await context.newPage()];
  const olga = await startSignIn(context, "olga");
  const adam = await startSignIn(context, "adam");

  await old.goto(olga);
  await expectHomeOf(old, "olga");
  await other.goto(adam);
  await expectHomeOf(other, "adam");

  // What the browser sends when a person comes back to a tab. Headless tabs are always visible.
  await old.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );

  await expect(old.getByRole("heading", { level: 1 })).toHaveText("Someone else signed in");
  await expect(old.getByText(/olga|adam/u)).toHaveCount(0);

  await old.getByRole("button", { name: "Reload the page" }).click();
  await expectHomeOf(old, "adam");
});
