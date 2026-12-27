// The public pages: how each kind is declared, and what the build makes from them.
import type { ComponentType, ReactNode } from "react";

import type { Messages } from "../language/catalogs.gen.ts";
import type { Language, translatorFor } from "../language/language.ts";
import type { DataPageName } from "./names.ts";

// A group of messages/*.json that has the title and the description of a page.
type PageTexts = {
  [Group in keyof Messages]: Messages[Group] extends { title: string; description: string }
    ? Group
    : never;
}[keyof Messages];

// A page written as a component. Add yours to pages.ts, and it is built in every language.
export interface WrittenPage {
  // Without the language: "/pricing" is also at /es/pricing.
  readonly path: `/${string}`;
  readonly texts: PageTexts;
  readonly Content: ComponentType;
}

// The lines above the text of a post, in content/blog/<name>/<language>.md.
export interface PostHeader {
  readonly title: string;
  readonly description: string;
  // Such as 2026-12-26.
  readonly date: string;
  // A draft is in no page, no list and no address.
  readonly draft: boolean;
}

// A page that the server makes from data, such as a result to share.
export interface DataPage {
  // What the page reports instead of its address, which holds the ID.
  readonly name: DataPageName;
  // The language that the data was made in.
  readonly language: Language;
  readonly draw: (t: ReturnType<typeof translatorFor>) => {
    readonly title: string;
    readonly description: string;
    readonly content: ReactNode;
  };
}

// Why there is no page to show.
export interface Refusal {
  readonly status: number;
  // Of a problem, with its text in messages/*.json.
  readonly code: string;
  // Where the reader can still pay for what they asked for.
  readonly payAt: string | null;
  // Of the reader.
  readonly language: Language;
}

// The files that every page loads.
export interface SiteAssets {
  readonly styles: ReadonlyArray<string>;
  readonly script: string;
}

export interface SiteInput {
  // Such as https://example.com, for the addresses that search engines and agents read.
  readonly origin: string;
  readonly assets: SiteAssets;
  // The text of each file below content/blog.
  readonly posts: ReadonlyMap<string, string>;
  readonly sizeOf: (image: string) => { readonly width: number; readonly height: number };
  // Whether something that is not a public page answers at this address.
  readonly isElsewhere: (address: string) => boolean;
}

export interface Site {
  readonly addresses: ReadonlyArray<string>;
  // Each file to serve: the pages, their Markdown, 404.html for each language, sitemap.xml,
  // robots.txt, llms.txt, and a feed for each language with posts.
  readonly files: ReadonlyMap<string, string>;
}

// Makes the whole site, or fails and names every page that is not right.
export const buildSite = async (input: SiteInput): Promise<Site> => {
  // Loaded late, so the server never holds the Markdown parser.
  const { makeSite } = await import("./internal/build.ts");

  return makeSite(input);
};

// The finished HTML of a page made from data, and of the page to show when there is none.
export { drawPage, drawRefusal } from "./internal/draw.ts";
