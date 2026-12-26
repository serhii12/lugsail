import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadCatalog, translatorFor } from "../../language/language.ts";
import type { DataPage, SiteAssets } from "../site.ts";
import { Document } from "./document.tsx";
import { Failed } from "./failed.tsx";
import { Missing } from "./missing.tsx";

export const htmlOf = (document: ComponentProps<typeof Document>): string =>
  `<!doctype html>${renderToStaticMarkup(createElement(Document, document))}`;

export const drawPage = async (page: DataPage, assets: SiteAssets): Promise<string> => {
  const catalog = await loadCatalog(page.language);
  const { content, ...texts } = page.draw(translatorFor(catalog));

  return htmlOf({ ...texts, catalog, assets, name: page.name, children: content });
};

export const drawRefusal = async (status: number, assets: SiteAssets): Promise<string> => {
  const catalog = await loadCatalog("en");
  const { notFound, error } = catalog.messages;

  return status === 404
    ? htmlOf({
        catalog,
        assets,
        title: notFound.title,
        children: createElement(Missing, { home: "/" }),
      })
    : htmlOf({
        catalog,
        assets,
        title: error.title,
        children: createElement(Failed, { isLimit: status === 429 }),
      });
};
