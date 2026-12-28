import type { Values } from "../deploy.ts";

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

// A tool can print a value in JSON, in a URL, or line by line, and a password without its URL. `cf` puts
// the answer of Cloudflare in JSON once more.
const formsOf = (value: string): ReadonlyArray<string> => {
  const lines = value.split(/\r?\n/u).map((line) => line.trim());
  const { password } = URL.canParse(value) ? new URL(value) : { password: "" };

  return [value, ...lines, password].flatMap((text) => {
    // A single brace or dash of a key file is no secret.
    if (text.length < 4 && text !== value) {
      return [];
    }

    return [text, inJson(text), inJson(inJson(text)), encodeURIComponent(text), decoded(text)];
  });
};

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// Puts the name of each secret in place of its value.
export const hidden = (text: string, names: ReadonlyArray<string>, values: Values): string => {
  const forms = names.flatMap((name) => {
    const value = values[name]?.trim() ?? "";

    return value === "" ? [] : formsOf(value).map((form) => [form, `<${name}>`] as const);
  });

  // The longest first, because one secret can be a part of another.
  return forms
    .toSorted(([a], [b]) => b.length - a.length)
    .reduce((shown, [form, name]) => shown.replaceAll(form, () => name), text);
};
