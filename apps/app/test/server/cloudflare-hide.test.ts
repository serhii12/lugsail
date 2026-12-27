import { expect, it } from "vite-plus/test";

import { hidden } from "../../hosting/cloudflare/hide.ts";

const show = (text: string, value: string) => hidden(text, ["KEY"], { KEY: value, OTHER: "open" });

it.each([
  ["as it is", "the key abc$1def is bad", "abc$1def"],
  ["in JSON", String.raw`{"key":"a\"b\\cd"}`, String.raw`a"b\cd`],
  ["in a URL", "https://host.example/?key=a%2Fb%3Dcd", "a/b=cd"],
  ["as one line of it", "line 2: second-half", "first-half\nsecond-half"],
  ["as the password of its URL", "wrong password: p@ss-word", "db://u:p%40ss-word@h/db"],
])("hides a value %s", (_name, text, value) => {
  const shown = show(text, value);

  expect(shown).toContain("<KEY>");
  expect(shown).not.toMatch(/abc\$1def|cd"|3Dcd|second-half|ss-word/u);
});

it("hides a secret that holds another one, whole", () => {
  expect(hidden("inner-and-more", ["A", "B"], { A: "inner", B: "inner-and-more" })).toBe("<B>");
});

it("leaves the rest, also with an empty secret", () => {
  expect(show("open, and nothing else", "")).toBe("open, and nothing else");
});
