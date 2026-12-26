// The app in a real browser. Every test also fails on any console error or CSP violation,
// so the strict CSP (no inline script or style, Trusted Types) is proven on every page.
import { expect, type Page, test } from "@playwright/test";

const problems = new Map<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];

  problems.set(page, seen);
  page.on("console", (message) => {
    if (message.type() === "error") {
      seen.push(message.text());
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
  // Chrome logs every 4xx response. The tests expect some (401 before sign-in) and
  // assert on them directly. CSP violations and script errors still fail here.
  const unexpected = (problems.get(page) ?? []).filter(
    (text) => !text.startsWith("Failed to load resource: the server responded with a status of 4"),
  );

  expect(unexpected).toEqual([]);
});

const signIn = async (page: Page, path = "/home") => {
  await page.goto(path);
  await expect(page).toHaveURL(/\/signin\?returnTo=/u);
  await page.getByRole("link", { name: "Continue to sign in" }).click();
  await expect(page).toHaveURL(path);
};

test("signs in through the IdP and returns to the page it started on", async ({ page }) => {
  await signIn(page);

  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(page.getByText("Signed in as e2e-user")).toBeVisible();
});

test("keeps the session in a __Host- cookie that scripts cannot read", async ({
  page,
  context,
}) => {
  await signIn(page);

  const session = (await context.cookies()).find((cookie) => cookie.name === "__Host-app_session");

  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(await page.evaluate(() => document.cookie)).not.toContain("app_session");
});

test("reloads a deep link (SPA fallback)", async ({ page }) => {
  await signIn(page);
  await page.reload();

  await expect(page).toHaveURL("/home");
  await expect(page.getByText("Signed in as e2e-user")).toBeVisible();
});

test("signs out, and a copy of the old cookie stops working", async ({
  page,
  context,
  playwright,
}) => {
  await signIn(page);

  const session = (await context.cookies()).find((cookie) => cookie.name === "__Host-app_session");

  // A separate client with only the copied cookie: the browser's own jar is not used.
  const replay = await playwright.request.newContext({
    baseURL: "http://localhost:4173",
    extraHTTPHeaders: { cookie: `__Host-app_session=${session?.value ?? ""}` },
  });

  expect((await replay.get("/api/v1/me")).status()).toBe(200);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/signin");

  expect((await replay.get("/api/v1/me")).status()).toBe(401);
  await replay.dispose();
});

test("answers 404 for a missing build file, not index.html", async ({ request }) => {
  const response = await request.get("/assets/index-missing.js");

  expect(response.status()).toBe(404);
  expect(response.headers()["content-type"]).toContain("application/problem+json");
});

test("reports Web Vitals to the server", async ({ page }) => {
  const beacon = page.waitForResponse((response) => response.url().endsWith("/api/events"));

  await page.goto("/signin");

  expect((await beacon).status()).toBe(204);
});
