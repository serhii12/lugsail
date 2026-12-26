import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

const source = readFileSync(
  join(import.meta.dirname, "../../src/client/styles/tokens.stylex.ts"),
  "utf8",
);

const TEXT = ["ink", "ink2", "ink3", "accent", "accentInk", "good", "bad"];
const SURFACES = ["bg", "surface", "sunken", "accentSoft"];
const FILLS_UNDER_ON_ACCENT = ["accent", "bad"];
const DECORATION = ["line", "shadowTint"];

const TOKEN = /^ {2}(\w+): \{ default: "([^"]+)", \[DARK\]: "([^"]+)" \},$/gmu;
const HSL = /^hsl\((\d+) (\d+)% (\d+)%\)$/u;

const colorBlock = source.slice(
  source.indexOf("export const color"),
  source.indexOf("export const space"),
);

const tokens = new Map(
  [...colorBlock.matchAll(TOKEN)].map(([, name = "", light = "", dark = ""]) => [
    name,
    { light, dark },
  ]),
);

const linear = (channel: number): number =>
  channel <= 0.040_45 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

// WCAG 2.2 relative luminance.
const luminance = (value: string): number => {
  const [hue = Number.NaN, saturation = Number.NaN, lightness = Number.NaN] = (
    HSL.exec(value) ?? []
  )
    .slice(1)
    .map(Number);

  const l = lightness / 100;
  const amplitude = (saturation / 100) * Math.min(l, 1 - l);

  const channel = (offset: number): number => {
    const k = (offset + hue / 30) % 12;

    return linear(l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };

  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
};

const ratio = (one: string, other: string): number => {
  const [low = 0, high = 0] = [luminance(one), luminance(other)].toSorted((a, b) => a - b);

  return (high + 0.05) / (low + 0.05);
};

const pairs = (foregrounds: ReadonlyArray<string>, backgrounds: ReadonlyArray<string>) =>
  (["light", "dark"] as const).flatMap((mode) =>
    foregrounds.flatMap((fore) => backgrounds.map((back) => ({ mode, fore, back }))),
  );

const contrastOf = ({ mode, fore, back }: ReturnType<typeof pairs>[number]): number =>
  ratio(tokens.get(fore)?.[mode] ?? "", tokens.get(back)?.[mode] ?? "");

describe("color contrast", () => {
  it("matches a worked example", () => {
    expect(ratio("hsl(0 0% 0%)", "hsl(0 0% 100%)")).toBeCloseTo(21, 5);
    // #767676 on white is the well-known 4.54:1.
    expect(ratio("hsl(0 0% 46%)", "hsl(0 0% 100%)")).toBeCloseTo(4.6, 1);
  });

  it("knows the use of every color token", () => {
    const declared = colorBlock.split("\n").filter((line) => /^ {2}\w+:/u.test(line));

    expect(tokens.size).toBe(declared.length);
    expect([...tokens.keys()].toSorted()).toEqual(
      [...new Set([...TEXT, ...SURFACES, ...DECORATION, "onAccent"])].toSorted(),
    );
  });

  it.each([...pairs(TEXT, SURFACES), ...pairs(["onAccent"], FILLS_UNDER_ON_ACCENT)])(
    "gives $fore text 4.5:1 on $back in $mode",
    (pair) => {
      expect(contrastOf(pair)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
