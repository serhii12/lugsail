import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";

import type { Catalog } from "../../language/language.ts";

interface LanguageProviderProps {
  readonly catalog: Catalog;
  readonly children: ReactNode;
}

export const LanguageProvider = ({ catalog, children }: LanguageProviderProps) => (
  <IntlProvider locale={catalog.language} messages={catalog.messages}>
    {children}
  </IntlProvider>
);
