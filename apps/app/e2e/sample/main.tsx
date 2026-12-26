import "../../src/client/styles/global.css";
import { createRoot } from "react-dom/client";

import { showLanguage } from "../../src/client/language.ts";
import { LanguageProvider } from "../../src/client/ui/language-provider.tsx";
import { loadCatalog, pickLanguage } from "../../src/language/language.ts";
import { Sample } from "./sample.tsx";

const wanted = new URLSearchParams(location.search).get("language") ?? "en";
const catalog = await loadCatalog(pickLanguage([wanted]));
const container = document.querySelector("#root");

if (container === null) {
  throw new Error("index.html must contain #root");
}

showLanguage(catalog);

createRoot(container).render(
  <LanguageProvider catalog={catalog}>
    <Sample />
  </LanguageProvider>,
);
