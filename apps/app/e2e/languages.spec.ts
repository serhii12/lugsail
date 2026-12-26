import { expect, type Page, test } from "@playwright/test";

const DIRECTIONS = { en: "ltr", es: "ltr", ar: "rtl", ja: "ltr" } as const;

const TITLES = { en: "Sign in", es: "Iniciar sesión", ar: "تسجيل الدخول", ja: "ログイン" };

type Tested = keyof typeof DIRECTIONS;

const TESTED: ReadonlyArray<Tested> = ["en", "es", "ar", "ja"];

// Fails on any error and on any break of the Content-Security-Policy.
const watch = async (page: Page) => {
  const seen: string[] = [];

  page.on("pageerror", (error) => seen.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("status of 4")) {
      seen.push(message.text());
    }
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(`CSP ${event.violatedDirective} ${event.blockedURI}`);
    });
  });

  return seen;
};

// Records what the page looked like each time something was drawn into it.
const recordLanguages = (page: Page) =>
  page.addInitScript(() => {
    new MutationObserver(() => {
      const { lang, dir } = document.documentElement;
      const text = document.querySelector("h1")?.textContent;

      if (text !== undefined) {
        const seen = JSON.parse(sessionStorage.getItem("seen") ?? "[]");

        sessionStorage.setItem("seen", JSON.stringify([...seen, `${lang} ${dir} ${text}`]));
      }
    }).observe(document, { childList: true, subtree: true });
  });

const plain = (text: string) =>
  text.replaceAll(/[\u00A0\u202F]/gu, " ").replaceAll(/[\u200E\u200F\u061C]/gu, "");

const SAMPLE = {
  en: {
    error: "Use a number from 0 to 600,000.",
    invites: [0, 1, 2, 3, 11, 100].map(
      (count) => `Ana, you have ${count} invitation${count === 1 ? "" : "s"}.`,
    ),
    order: ["Total: $12.00", "Paid on December 26, 2026", "With Ana, Raj, and Yui"],
  },
  es: {
    error: "Usa un número entre 0 y 600.000.",
    invites: [0, 1, 2, 3, 11, 100].map(
      (count) => `Ana, tienes ${count} invitaci${count === 1 ? "ón" : "ones"}.`,
    ),
    order: ["Total: 12,00 US$", "Pagado el 26 de diciembre de 2026", "Con Ana, Raj y Yui"],
  },
  ar: {
    error: "استخدم رقمًا بين 0 و600,000.",
    invites: [
      "Ana، ليس لديك دعوات.",
      "Ana، لديك دعوة واحدة.",
      "Ana، لديك دعوتان.",
      "Ana، لديك 3 دعوات.",
      "Ana، لديك 11 دعوةً.",
      "Ana، لديك 100 دعوة.",
    ],
    order: ["المجموع: 12.00 US$", "تاريخ الدفع: 26 ديسمبر 2026", "مع Ana وRaj وYui"],
  },
  ja: {
    error: "0から600,000までの数字を入力してください。",
    invites: [0, 1, 2, 3, 11, 100].map((count) => `Anaさん、招待が${count}件あります。`),
    order: ["合計：$12.00", "支払日：2026年12月26日", "メンバー：Ana、Raj、Yui"],
  },
};

for (const language of TESTED) {
  test.describe(`in ${language}`, () => {
    test.use({ locale: language });

    test("shows the page in the language of the browser from the first paint", async ({ page }) => {
      const problems = await watch(page);
      const loaded: string[] = [];

      page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
      await recordLanguages(page);
      await page.goto("/signin");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLES[language]);

      const seen: string[] = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("seen") ?? "[]"),
      );

      expect([...new Set(seen)]).toEqual([
        `${language} ${DIRECTIONS[language]} ${TITLES[language]}`,
      ]);

      // Four languages are in this build, and a visitor loads one.
      expect(loaded.filter((path) => /\/assets\/(?:en|es|ar|ja)-/u.test(path))).toHaveLength(1);
      expect(problems).toEqual([]);
    });

    test("shows a plural, a price, a date and an API error", async ({ page }) => {
      const problems = await watch(page);

      await page.goto(`/sample/?language=${language}`);
      await expect(page.locator("html")).toHaveAttribute("dir", DIRECTIONS[language]);
      await page.getByRole("button").click();
      await expect(page.getByRole("alert")).toHaveText(SAMPLE[language].error);
      expect(await page.locator("li").allTextContents()).toEqual(SAMPLE[language].invites);
      expect(
        (await page.locator("section").nth(1).locator("p").allTextContents()).map(plain),
      ).toEqual(SAMPLE[language].order);
      expect(problems).toEqual([]);
    });
  });
}

test("uses the saved choice before the list of the browser", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    locale: "es-MX",
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL ?? "").origin,
          localStorage: [{ name: "language", value: "ar" }],
        },
      ],
    },
  });

  const page = await context.newPage();

  await page.goto("/signin");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await context.close();
});

test("mirrors the page in Arabic", async ({ browser }) => {
  const titleIn = async (locale: string) => {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();

    await page.goto("/signin");

    const isOnLeft = await page.getByRole("heading").evaluate((title) => {
      const text = document.createRange();

      text.selectNodeContents(title);

      const { left, right } = text.getBoundingClientRect();

      return (left + right) / 2 < innerWidth / 2;
    });

    await context.close();

    return isOnLeft ? "left" : "right";
  };

  expect(await titleIn("en")).toBe("left");
  expect(await titleIn("ar")).toBe("right");
});

test("makes text in the Worker for many requests at once, and never mixes two languages", async ({
  request,
}) => {
  const textIn = async (language: Tested) =>
    (await request.get(`/__e2e/text?language=${language}`)).json();

  const arabic = await textIn("ar");
  const japanese = await textIn("ja");

  expect(arabic).toEqual({
    language: "ar",
    lines: [
      "الرئيسية",
      "استخدم 0 حرف كحد أقصى.",
      "استخدم حرفًا واحدًا كحد أقصى.",
      "استخدم حرفين كحد أقصى.",
      "استخدم 3 أحرف كحد أقصى.",
      "استخدم 11 حرفًا كحد أقصى.",
      "استخدم 100 حرف كحد أقصى.",
      expect.stringContaining("12.00"),
      "26 ديسمبر 2026",
    ],
  });

  expect(japanese.lines[0]).toBe("ホーム");

  const together = await Promise.all(
    Array.from({ length: 80 }, (_, index) => textIn(index % 2 === 0 ? "ar" : "ja")),
  );

  expect(together).toEqual(
    Array.from({ length: 80 }, (_, index) => (index % 2 === 0 ? arabic : japanese)),
  );
});
