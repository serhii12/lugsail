import { describe, expect, it } from "vite-plus/test";

import { loadCatalog, pickLanguage } from "../../src/language/language.ts";

describe("pickLanguage", () => {
  // The test run has at least English, Spanish, Arabic and Japanese. No app can have xx or yy.
  it.each([
    [["ja"], "ja"],
    [["es-PR", "ja"], "es"],
    [["xx", "ar-YE", "es"], "ar"],
    [["ES"], "es"],
    [["xx", "yy"], "en"],
    [[], "en"],
    [["", "not a language", "es"], "es"],
    // Japanese in Latin letters is not what a reader of that asks for.
    [["ja-Latn"], "en"],
  ])("for %j is %s", (wanted, expected) => {
    expect(pickLanguage(wanted)).toBe(expected);
  });
});

describe("loadCatalog", () => {
  it("gives the texts and the direction of the language", async () => {
    const catalog = await loadCatalog(pickLanguage(["ar"]));

    expect(catalog).toMatchObject({
      language: "ar",
      direction: "rtl",
      messages: { home: { title: "الرئيسية" } },
    });
  });
});
