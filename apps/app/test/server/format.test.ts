import { describe, expect, it } from "vite-plus/test";

import { formatFor } from "../../src/language/format.ts";

// Late on New Year's Eve in UTC, which is the next day in Tokyo.
const LATE = new Date("2026-12-31T20:00:00Z");

// Some languages put a no-break space or a direction mark in the text.
const plain = (text: string) =>
  text.replaceAll(/[\u00A0\u202F]/gu, " ").replaceAll(/[\u200E\u200F\u061C]/gu, "");

const written = (language: string, timeZone?: string) => {
  const format = formatFor(language, timeZone);

  return [
    format.number(1_234_567.5),
    format.money(12.5, "USD"),
    format.money(1_200, "JPY"),
    format.date(LATE),
    format.list(["Ana", "Raj", "Yui"]),
  ].map(plain);
};

describe("formatFor", () => {
  it.each([
    ["en", ["1,234,567.5", "$12.50", "¥1,200", "December 31, 2026", "Ana, Raj, and Yui"]],
    ["es", ["1.234.567,5", "12,50 US$", "1200 JPY", "31 de diciembre de 2026", "Ana, Raj y Yui"]],
    ["ja", ["1,234,567.5", "$12.50", "￥1,200", "2026年12月31日", "Ana、Raj、Yui"]],
    ["ar", ["1,234,567.5", "12.50 US$", "1,200 JP¥", "31 ديسمبر 2026", "Ana وRaj وYui"]],
  ])("writes the way %s does, in UTC when no time zone is known", (language, expected) => {
    expect(written(language)).toEqual(expected);
  });

  it("writes a date in the time zone of the reader", () => {
    expect(formatFor("en", "Asia/Tokyo").date(LATE)).toBe("January 1, 2027");
  });

  it("uses UTC for a time zone that does not exist", () => {
    expect(formatFor("en", "Mars/Olympus").date(LATE)).toBe("December 31, 2026");
  });

  it("takes other styles", () => {
    const format = formatFor("en");

    expect(format.number(0.25, { style: "percent" })).toBe("25%");
    expect(format.date(LATE, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })).toBe(
      "20:00",
    );
  });
});
