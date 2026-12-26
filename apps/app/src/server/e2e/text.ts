import { formatFor } from "../../language/format.ts";
import { loadCatalog, pickLanguage, translatorFor } from "../../language/language.ts";

// Text made in the Worker, as an email would be.
export const workerText = async (url: URL): Promise<Response> => {
  const language = pickLanguage(url.searchParams.getAll("language"));
  const t = translatorFor(await loadCatalog(language));
  const format = formatFor(language);

  const lines = [
    t("home.title"),
    ...[0, 1, 2, 3, 11, 100].map((max) => t("field.too-long", { max })),
    format.money(12, "USD"),
    format.date(new Date("2026-12-26T20:00:00Z")),
  ];

  return Response.json({ language, lines });
};
