import { Predicate } from "effect";
import { createTranslator } from "use-intl/core";

import type { Catalog, MessageKey } from "../../../../language/language.ts";

interface Branch {
  readonly [name: string]: string | Branch;
}

const textAt = (texts: Branch, key: string): string => {
  const [name = "", ...rest] = key.split(".");
  const found = texts[name];

  if (found === undefined || Predicate.isString(found) !== (rest.length === 0)) {
    throw new Error(`No text has the key ${key}`);
  }

  return Predicate.isString(found) ? found : textAt(found, rest.join("."));
};

// The text for a key that is only known when the program runs. It throws when a value
// is missing, where a translator would show the key.
export const textOf = (
  { language, messages }: Catalog,
  key: MessageKey,
  values: Readonly<Record<string, string>>,
): string =>
  createTranslator({
    locale: language,
    messages: { text: textAt({ ...messages }, key) },
    onError: (error) => {
      throw error;
    },
  })("text", values);
