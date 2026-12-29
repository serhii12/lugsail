import { createContext, use } from "react";
import { useLocale } from "use-intl";

import { type Format, formatFor } from "../language/format.ts";
import type { Catalog, Language } from "../language/language.ts";

const SAVED = "language";

// A browser that blocks storage throws, and the app must still start and switch.
const withStorage = <A>(run: (storage: Storage) => A): A | null => {
  try {
    return run(localStorage);
  } catch {
    return null;
  }
};

export const wantedLanguages = (): ReadonlyArray<string> => {
  const saved = withStorage((storage) => storage.getItem(SAVED));

  return saved === null ? navigator.languages : [saved, ...navigator.languages];
};

export const saveLanguage = (language: Language): void => {
  withStorage((storage) => storage.setItem(SAVED, language));
};

export const showLanguage = ({ language, messages }: Catalog): void => {
  document.documentElement.lang = language;
  document.title = messages.app.name;
};

export const ChooseLanguage = createContext<(language: Language) => Promise<void>>(() =>
  Promise.reject(new Error("Render LanguageProvider around this component.")),
);

export const useChooseLanguage = () => use(ChooseLanguage);

export const useFormat = (): Format =>
  formatFor(useLocale(), new Intl.DateTimeFormat().resolvedOptions().timeZone);
