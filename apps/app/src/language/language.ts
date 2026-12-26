// The languages of the app: which one to use, and its texts.
import { createTranslator } from "use-intl/core";

import { catalogs, languages, type Messages } from "./catalogs.gen.ts";

export type Language = (typeof languages)[number];

export const languageNames: ReadonlyArray<Language> = languages;

declare module "use-intl/core" {
  interface AppConfig {
    Messages: Messages;
  }
}

type AnyText<T> = { readonly [K in keyof T]: T[K] extends string ? string : AnyText<T[K]> };

// The texts of any language, with the keys of English.
export type Texts = AnyText<Messages>;

type KeyIn<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${KeyIn<T[K]>}`;
}[keyof T & string];

// The address of one text in the message files, such as home.title.
export type MessageKey = KeyIn<Messages>;

export interface Catalog {
  readonly language: string;
  readonly messages: Texts;
}

// Two codes for the same language have the same shortest form: zh-SG for zh-Hans-SG.
const localeOf = (code: string) => {
  try {
    const { baseName, language, region } = new Intl.Locale(code);
    const { script } = new Intl.Locale(baseName).maximize();
    const shortest = new Intl.Locale(baseName).minimize().baseName;
    const { region: likelyRegion } = new Intl.Locale(`${language}-${script}`).maximize();

    return { shortest, region, likelyRegion, readable: `${language}-${script}` };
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
        readable.find(({ locale }) => locale?.shortest === want?.shortest),
        readable.find(({ locale }) => locale?.region === undefined),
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
