import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadCatalog, translatorFor } from "../../language/language.ts";
import type { DataPage, Refusal, SiteAssets } from "../site.ts";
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

// A refusal that says what the reader can do is its own title. Anything else is something that went wrong.
const isAnswer = ({ status }: Refusal): boolean => status >= 400 && status < 500 && status !== 429;

export const drawRefusal = async (refusal: Refusal, assets: SiteAssets): Promise<string> => {
  const catalog = await loadCatalog(refusal.language);
  const { notFound, error, problem } = catalog.messages;

  if (refusal.status === 404) {
    return htmlOf({
      catalog,
      assets,
      title: notFound.title,
      children: createElement(Missing, { home: "/" }),
    });
  }

  const text = new Map(Object.entries(problem)).get(refusal.code) ?? problem.unknown;
  const title = isAnswer(refusal) ? text : error.title;

  return htmlOf({
    catalog,
    assets,
    title,
    children: createElement(Failed, {
      title,
      text: isAnswer(refusal) ? null : text,
      payAt: refusal.payAt,
    }),
  });
};
