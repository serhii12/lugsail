import { globSync, readFileSync } from "node:fs";
import { join, parse } from "node:path";

import { expect, test } from "@playwright/test";

import { SIGN_IN } from "../settings.ts";

const MESSAGES = join(import.meta.dirname, "../messages");

const codes = globSync("*.json", { cwd: MESSAGES }).map((file) => parse(file).name);

// At /signin, and different in every language. With sign-in off, there is no page.
const titleIn = (language: string): string => {
  const texts = JSON.parse(readFileSync(join(MESSAGES, `${language}.json`), "utf8"));

  return (SIGN_IN === null ? texts.notFound : texts.signIn).title;
};

// German has long words, and Japanese has no spaces to break a line at.
for (const language of ["de", "ja"]) {
  test(`loads only ${language}, paints no other language first, and fits a small screen`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      locale: language,
      viewport: { width: 320, height: 640 },
    });

    const page = await context.newPage();
    const files: string[] = [];

    page.on("request", (request) => files.push(new URL(request.url()).pathname));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", ({ violatedDirective }) => {
        sessionStorage.setItem(`CSP ${violatedDirective}`, "seen");
      });
      new MutationObserver(() => {
        const title = document.querySelector("h1")?.textContent;

        if (title !== undefined) {
          sessionStorage.setItem(`${document.documentElement.lang} ${title}`, "seen");
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto("/signin?error=expired");
    await expect(page.getByRole("heading")).toBeVisible();

    expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([
      `${language} ${titleIn(language)}`,
    ]);
    expect(
      files.filter((path) => codes.some((code) => path.startsWith(`/assets/${code}-`))),
    ).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await context.close();
  });
}

test("shows the saved language, and not the one of the browser", async ({ browser, baseURL }) => {
  const origin = new URL(baseURL ?? "").origin;

  const context = await browser.newContext({
    locale: "de",
    storageState: {
      cookies: [],
      origins: [{ origin, localStorage: [{ name: "language", value: "ja" }] }],
    },
  });

  const page = await context.newPage();

  await page.goto("/signin");
  await expect(page.getByRole("heading")).toHaveText(titleIn("ja"));
  await context.close();
});

test("makes text in the Worker for many requests at once, and never mixes two languages", async ({
  request,
}) => {
  const textIn = async (language: string) =>
    (await request.get(`/__e2e/text?language=${language}`)).json();

  const languages = Array.from({ length: 80 }, (_, index) => (index % 2 === 0 ? "de" : "ja"));
  const german = await textIn("de");
  const japanese = await textIn("ja");

  expect(german).not.toEqual(japanese);
  expect(await Promise.all(languages.map(textIn))).toEqual(
    languages.map((language) => (language === "de" ? german : japanese)),
  );
});
