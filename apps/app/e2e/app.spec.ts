// The app in a real browser. The public pages have their own file. Every test also fails on any console error or CSP violation,
// so the strict CSP (no inline script or style, Trusted Types) is proven on every page.
import { type ConsoleMessage, expect, type Page, test } from "@playwright/test";

import { SIGN_IN } from "../settings.ts";
import { SESSION } from "../test/support/cookies.ts";
import { userIdOf } from "./user-id.ts";

const problems = new Map<Page, string[]>();

// Chrome logs every failed response as a console error. This one is expected: the client asks
// who is signed in before anyone is.
const isSignedOutAnswer = (message: ConsoleMessage): boolean =>
  message.text().includes("the server responded with a status of 401") &&
  new URL(message.location().url).pathname === "/api/v1/me";

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];

  problems.set(page, seen);
  page.on("console", (message) => {
    if (message.type() === "error" && !isSignedOutAnswer(message)) {
      seen.push(`${message.text()} ${message.location().url}`);
    }
  });
  page.on("pageerror", (error) => seen.push(error.message));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(`CSP ${event.violatedDirective} ${event.blockedURI}`);
    });
  });
});

test.afterEach(({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

const signIn = async (page: Page, path = "/home") => {
  test.skip(SIGN_IN === null, "Sign-in is off");
  await page.goto(path);
  await expect(page).toHaveURL(/\/signin\?returnTo=/u);
  await page.getByRole("link", { name: "Continue to sign in" }).click();
  await expect(page).toHaveURL(path);
};

for (const path of ["/", "/signin", "/a/deep/link"]) {
  test(`sends the strict policy with the HTML at ${path}`, async ({ request }) => {
    const headers = (await request.get(path)).headers();

    expect(headers["content-type"]).toContain("text/html");
    expect(headers["content-security-policy"]).toContain(
      "default-src 'self'; script-src 'self'; style-src 'self';",
    );
    expect(headers["content-security-policy"]).toContain("require-trusted-types-for 'script'");
    expect(headers["content-security-policy"]).not.toMatch(/unsafe-|\*/u);
  });
}

test("tells a deploy kit that it is up, and which commit runs", async ({ request }) => {
  const [up, version] = await Promise.all([request.get("/up"), request.get("/version.json")]);

  expect([up.status(), version.status()]).toEqual([200, 200]);
  expect(await version.json()).toEqual({ sha: expect.any(String) });
});

test("has no sign-in page and no /auth route when sign-in is off", async ({ page, request }) => {
  test.skip(SIGN_IN !== null, "Sign-in is on");

  await page.goto("/signin");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  expect((await request.get("/auth/login", { maxRedirects: 0 })).status()).toBe(404);
  await page.goto("/");
  await expect(page.locator('a[href="/home"]')).toHaveCount(0);
});

test("signs in through the IdP and returns to the page it started on", async ({ page }) => {
  await signIn(page);

  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText(`Signed in as ${await userIdOf(page)}`)).toBeVisible();
  // The name that the provider has for this person.
  await expect(page.getByText("e2e-user")).toHaveCount(0);
});

test("keeps the session in a __Host- cookie that scripts cannot read", async ({
  page,
  context,
}) => {
  await signIn(page);

  const session = (await context.cookies()).find((cookie) => cookie.name === SESSION);

  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(await page.evaluate(() => document.cookie)).not.toContain("session");
});

test("reloads a deep link (SPA fallback)", async ({ page }) => {
  await signIn(page);
  await page.reload();

  await expect(page).toHaveURL("/home");
  await expect(page.getByText(`Signed in as ${await userIdOf(page)}`)).toBeVisible();
  // The name that the provider has for this person.
  await expect(page.getByText("e2e-user")).toHaveCount(0);
});

test("signs out, and a copy of the old cookie stops working", async ({
  page,
  context,
  playwright,
}) => {
  await signIn(page);

  const session = (await context.cookies()).find((cookie) => cookie.name === SESSION);

  // A separate client with only the copied cookie: the browser's own jar is not used.
  const replay = await playwright.request.newContext({
    baseURL: "http://localhost:4173",
    extraHTTPHeaders: { cookie: `${SESSION}=${session?.value ?? ""}` },
  });

  expect((await replay.get("/api/v1/me")).status()).toBe(200);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/signin");

  expect((await context.cookies()).map(({ name }) => name)).not.toContain(SESSION);
  expect((await replay.get("/api/v1/me")).status()).toBe(401);
  await replay.dispose();
});

test("answers 404 for a missing build file, not a page", async ({ request }) => {
  const response = await request.get("/assets/index-missing.js");

  expect(response.status()).toBe(404);
  expect(response.headers()["content-type"]).toContain("application/problem+json");
});

test("reports Web Vitals to the server", async ({ page }) => {
  const beacon = page.waitForResponse((response) => response.url().endsWith("/api/events"));

  await page.goto("/signin");

  expect((await beacon).status()).toBe(204);
});

test("reports one view of the page that a redirect ends at", async ({ page }) => {
  test.skip(SIGN_IN === null, "Sign-in is off");

  const views: unknown[] = [];

  page.on("request", (request) => {
    if (request.url().endsWith("/api/events/named")) {
      views.push(request.postDataJSON());
    }
  });
  await page.goto("/home");
  await expect(page).toHaveURL(/\/signin/u);
  await page.waitForLoadState("networkidle");

  expect(views).toEqual([{ name: "page_viewed", page: "/signin" }]);
});
