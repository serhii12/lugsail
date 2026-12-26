// The languages of the app: which one to use, and its texts.
import { createTranslator } from "use-intl/core";

import { catalogs, languages, type Messages } from "./catalogs.gen.ts";

export type Language = (typeof languages)[number];

declare module "use-intl/core" {
  interface AppConfig {
    Locale: Language;
    Messages: Messages;
  }
}

export interface Catalog {
  readonly language: Language;
  readonly direction: "ltr" | "rtl";
  readonly messages: Messages;
}

const DEFAULT_LANGUAGE: Language = "en";

// Fills in the script and region that a short code leaves out: zh-TW becomes zh-Hant-TW.
const complete = (code: string): Intl.Locale | null => {
  try {
    return new Intl.Locale(code).maximize();
  } catch {
    return null;
  }
};

const closestTo = (code: string): Language | undefined => {
  const wanted = complete(code);

  const readable = languages.filter((language) => {
    const offered = complete(language);

    return offered?.language === wanted?.language && offered?.script === wanted?.script;
  });

  return readable.find((language) => complete(language)?.region === wanted?.region) ?? readable[0];
};

// The first wanted language that the app has, or English. A region that is missing falls back to
// the same language, never to another script.
export const pickLanguage = (wanted: ReadonlyArray<string>): Language =>
  wanted.map(closestTo).find((language) => language !== undefined) ?? DEFAULT_LANGUAGE;

export const loadCatalog = async (language: Language): Promise<Catalog> => {
  const { direction, load } = catalogs[language];
  const { default: messages } = await load();

  return { language, direction, messages };
};

// Give each request, email or page its own translator. There is no current language to share.
export const translatorFor = ({ language, messages }: Catalog) =>
  createTranslator({ locale: language, messages });
