import { useLocale } from "use-intl";

import { type Format, formatFor } from "../language/format.ts";
import type { Catalog, Language } from "../language/language.ts";

const SAVED = "language";

// A browser that blocks storage throws here, and the app must still start.
const readSaved = (): string | null => {
  try {
    return localStorage.getItem(SAVED);
  } catch {
    return null;
  }
};

export const savedLanguages = (): ReadonlyArray<string> => {
  const saved = readSaved();

  return saved === null ? navigator.languages : [saved, ...navigator.languages];
};

// The page shows it after a reload. Signing out clears it, with all other storage.
export const saveLanguage = (language: Language): void => {
  localStorage.setItem(SAVED, language);
};

export const showLanguage = ({ language, direction, messages }: Catalog): void => {
  document.documentElement.lang = language;
  document.documentElement.dir = direction;
  document.title = messages.app.name;
};

// Numbers, money, dates and lists in the language and the time zone of the reader.
export const useFormat = (): Format =>
  formatFor(useLocale(), new Intl.DateTimeFormat().resolvedOptions().timeZone);
