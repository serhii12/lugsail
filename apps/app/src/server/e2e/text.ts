import { formatFor } from "../../language/format.ts";
import { loadCatalog, pickLanguage, translatorFor } from "../../language/language.ts";

// Text made in the server, as an email would be.
export const workerText = async (url: URL): Promise<Response> => {
  const language = pickLanguage(url.searchParams.getAll("language"));
  const t = translatorFor(await loadCatalog(language));

  return Response.json([language, t("home.title"), formatFor(language).money(12, "USD")]);
};
