import { type ReactNode, useRef, useState } from "react";
import { IntlProvider } from "use-intl";

import { type Catalog, type Language, loadCatalog, typedTexts } from "../../language/language.ts";
import { ChooseLanguage, saveLanguage, showLanguage } from "../language.ts";

interface LanguageProviderProps {
  readonly first: Catalog;
  readonly children: ReactNode;
}

export const LanguageProvider = ({ first, children }: LanguageProviderProps) => {
  const [catalog, setCatalog] = useState(first);
  const chosen = useRef<Language | null>(null);

  const choose = async (language: Language) => {
    chosen.current = language;
    saveLanguage(language);

    const next = await loadCatalog(language);

    // An earlier choice can load later.
    if (chosen.current === language) {
      showLanguage(next);
      setCatalog(next);
    }
  };

  return (
    <ChooseLanguage value={choose}>
      <IntlProvider locale={catalog.language} messages={typedTexts(catalog.messages)}>
        {children}
      </IntlProvider>
    </ChooseLanguage>
  );
};
