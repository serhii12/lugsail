import { expect, type Page, test } from "@playwright/test";

import { SIGN_IN } from "../settings.ts";
import { SESSION } from "../test/support/cookies.ts";

const RESULT = `/__e2e/r/${"result".padEnd(43, "-")}`;

const PAGES = [
  ["/", "en"],
  ["/es/", "es"],
  ["/de/", "de"],
  ["/fr/", "fr"],
  ["/ja/", "ja"],
  ["/blog/", "en"],
  ["/blog/paper", "en"],
  ["/es/blog/paper", "es"],
  [RESULT, "de"],
] as const;

// Without scripts in the page, Chromium still reports a blocked file to the console.
const complaintsOf = (page: Page) => {
  const complaints: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      complaints.push(message.text());
    }
  });
  page.on("pageerror", (error) => complaints.push(error.message));

  return complaints;
};

for (const [colorScheme, background] of [
  ["light", "rgb(245, 247, 250)"],
  ["dark", "rgb(15, 19, 26)"],
] as const) {
  test(`shows every public page in ${colorScheme} with JavaScript off`, async ({ browser }) => {
    const context = await browser.newContext({
      colorScheme,
      javaScriptEnabled: false,
      viewport: { width: 320, height: 640 },
    });

    const look = async ([address, language]: (typeof PAGES)[number]) => {
      const page = await context.newPage();
      const complaints = complaintsOf(page);
      const response = await page.goto(address);

      expect(response?.status()).toBe(200);
      expect(response?.headers()["content-security-policy"]).toContain("script-src 'self'");
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("font-size", "30px");
      await expect(page.locator("body > div")).toHaveCSS("background-color", background);
      expect(await page.locator("html").evaluate((html) => html.scrollWidth)).toBe(320);
      expect(complaints).toEqual([]);
    };

    await Promise.all(PAGES.map(look));
    await context.close();
  });
}

test("runs one small script, which reports the page and a click with no cookie", async ({
  page,
  context,
}) => {
  await context.addCookies([
    { name: SESSION, value: "any", domain: "localhost", path: "/", secure: true },
  ]);

  const complaints = complaintsOf(page);
  const scripts: string[] = [];

  page.on("response", (response) => {
    if (response.request().resourceType() === "script") {
      scripts.push(response.url());
    }
  });

  const reported = () => page.waitForRequest((request) => request.url().endsWith("/events/named"));

  const visit = async (address: string, name: string) => {
    const [report] = await Promise.all([reported(), page.goto(address)]);
    const headers = await report.allHeaders();

    expect(report.postDataJSON()).toEqual({ name: "page_viewed", page: name });
    expect((await report.response())?.status()).toBe(204);
    expect(headers["cookie"]).toBeUndefined();
    expect(headers["referer"]).toBeUndefined();
  };

  await visit("/blog/paper", "/blog/paper");
  await visit(RESULT, "result");
  expect(scripts).toHaveLength(2);
  expect(await page.evaluate(() => "injected" in window)).toBe(false);

  if (SIGN_IN !== null) {
    await Promise.all([reported(), page.goto("/")]);

    const [click] = await Promise.all([
      page.waitForRequest((request) => request.postData()?.includes("app_opened") === true),
      page.locator('a[href="/home"]').click(),
    ]);

    expect(click.postDataJSON()).toEqual({ name: "app_opened", page: "/" });
    await expect(page).toHaveURL(/\/signin/u);
  }

  expect(complaints.filter((text) => !text.includes("status of 401"))).toEqual([]);
});

test("sends the same page with and without a session", async ({ request }) => {
  const compare = async ([address]: (typeof PAGES)[number]) => {
    const plain = await request.get(address);
    const signedIn = await request.get(address, { headers: { cookie: `${SESSION}=any` } });

    expect(await signedIn.text()).toBe(await plain.text());
    expect(signedIn.headers()["set-cookie"]).toBeUndefined();
  };

  await Promise.all(PAGES.map(compare));
});

for (const [address, language] of [
  ["/nothing", "en"],
  ["/de/blog/paper", "de"],
  ["/blog/secret", "en"],
] as const) {
  test(`answers a real 404 at ${address}`, async ({ page }) => {
    const response = await page.goto(address);

    expect(response?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
}

test("has the lists and the Markdown that agents read", async ({ request }) => {
  const markdown = await request.get("/blog/paper.md");

  expect(markdown.headers()["content-type"]).toContain("text/markdown");
  expect(markdown.headers()["x-robots-tag"]).toBe("noindex");
  expect(await markdown.text()).toContain("# Paper & ink");
  expect((await request.get("/")).headers()["x-robots-tag"]).toBeUndefined();

  const llms = await (await request.get("/llms.txt")).text();
  const links = [...llms.matchAll(/\]\((\S+)\)/gu)].map(([, url = ""]) => url);

  expect(links.length).toBeGreaterThan(5);

  const wanted = [...links, "/sitemap.xml", "/robots.txt", "/blog/feed.xml"];
  const statuses = await Promise.all(wanted.map(async (url) => (await request.get(url)).status()));

  expect(new Set(statuses)).toEqual(new Set([200]));
});
