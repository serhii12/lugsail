// The languages of the app: which one to use, and its texts.
import { createTranslator } from "use-intl/core";

import { catalogs, languages, type Messages } from "./catalogs.gen.ts";

export type Language = (typeof languages)[number];

declare module "use-intl/core" {
  interface AppConfig {
    Messages: Messages;
  }
}

type AnyText<T> = { readonly [K in keyof T]: T[K] extends string ? string : AnyText<T[K]> };

// The texts of any language, with the keys of English.
export type Texts = AnyText<Messages>;

export interface Catalog {
  readonly language: string;
  readonly messages: Texts;
}

// Fills in the script and region that a short code leaves out: zh-TW becomes zh-Hant-TW.
const localeOf = (code: string) => {
  try {
    const { baseName, language, region } = new Intl.Locale(code);
    const { script, region: fullRegion } = new Intl.Locale(baseName).maximize();
    const { region: likelyRegion } = new Intl.Locale(`${language}-${script}`).maximize();

    return { baseName, region, fullRegion, likelyRegion, readable: `${language}-${script}` };
  } catch {
    return null;
  }
};

// The first wanted language that is there: the same one, then one with no region, then the region
// where most of its readers are, then the first by name. Never another script.
export const closestLanguage = <L extends string>(
  offered: ReadonlyArray<L>,
  wanted: ReadonlyArray<string>,
): L | undefined => {
  const byName = offered.toSorted().map((name) => ({ name, locale: localeOf(name) }));

  return wanted
    .map(localeOf)
    .flatMap((want) => {
      const readable = byName.filter(({ locale }) => want && locale?.readable === want.readable);

      return [
        readable.find(({ locale }) => locale?.baseName === want?.baseName),
        readable.find(({ locale }) => locale?.region === undefined),
        readable.find(({ locale }) => locale?.region === want?.fullRegion),
        readable.find(({ locale }) => locale?.region === want?.likelyRegion),
        readable[0],
      ];
    })
    .find((found) => found !== undefined)?.name;
};

export const pickLanguage = (wanted: ReadonlyArray<string>): Language =>
  closestLanguage(languages, wanted) ?? "en";

export const loadCatalog = async (language: Language): Promise<Catalog> => {
  const { default: messages } = await catalogs[language]();

  return { language, messages };
};

// A call learns the placeholders of a message from the English text in its type. The check of the
// message files gives every language the same ones.
export function typedTexts(texts: Texts): Messages;
export function typedTexts(texts: Texts): Texts {
  return texts;
}

// Give each request, email or page its own translator. There is no current language to share.
export const translatorFor = ({ language, messages }: Catalog) =>
  createTranslator({ locale: language, messages: typedTexts(messages) });
