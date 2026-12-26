import type { ReactNode } from "react";

import type { Language } from "../../language/language.ts";

export interface Image {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export interface SitePage {
  // The address without the language. The translations of a page share it.
  readonly path: string;
  readonly language: Language;
  readonly title: string;
  readonly description: string;
  readonly content: ReactNode;
  // The text for agents. Without it, the text is taken from the page.
  readonly markdown?: string;
  readonly image?: Image | undefined;
  // For a post, as in 2026-12-26.
  readonly date?: string;
}

// The address decides the language, and English has no prefix.
export const addressOf = ({ language, path }: Pick<SitePage, "language" | "path">): string =>
  language === "en" ? path : `/${language}${path}`;

const withoutEnding = (address: string): string =>
  address.endsWith("/") ? `${address}index` : address;

export const htmlFileOf = (address: string): string => `${withoutEnding(address).slice(1)}.html`;

export const markdownAddressOf = (address: string): string => `${withoutEnding(address)}.md`;

export const feedAddressOf = (language: Language): string =>
  addressOf({ language, path: "/blog/feed.xml" });

export const translationsOf = (
  page: SitePage,
  pages: ReadonlyArray<SitePage>,
): ReadonlyArray<SitePage> => pages.filter(({ path }) => path === page.path);

export const nameOfLanguage = (language: Language): string =>
  new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
