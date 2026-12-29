import type { ComponentType, ReactNode } from "react";

import type { Messages } from "../language/catalogs.gen.ts";
import type { Language, translatorFor } from "../language/language.ts";
import type { DataPageName } from "./names.ts";

// The group of messages/*.json with the title and the description.
type PageTexts = {
  [Group in keyof Messages]: Messages[Group] extends { title: string; description: string }
    ? Group
    : never;
}[keyof Messages];

// Add yours to pages.ts, and it is built in every language.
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

export interface DataPage {
  // In place of the address, which holds the ID.
  readonly name: DataPageName;
  readonly language: Language;
  readonly draw: (t: ReturnType<typeof translatorFor>) => {
    readonly title: string;
    readonly description: string;
    readonly content: ReactNode;
  };
}

export interface Refusal {
  readonly status: number;
  readonly code: string;
  readonly payAt: string | null;
  readonly language: Language;
}

export interface SiteAssets {
  readonly styles: ReadonlyArray<string>;
  readonly script: string;
}

export interface SiteInput {
  // Such as https://example.com.
  readonly origin: string;
  readonly assets: SiteAssets;
  // By the path below content/blog.
  readonly posts: ReadonlyMap<string, string>;
  readonly sizeOf: (image: string) => { readonly width: number; readonly height: number };
  // Whether something that is not a public page answers at this address.
  readonly isElsewhere: (address: string) => boolean;
}

export interface Site {
  readonly addresses: ReadonlyArray<string>;
  readonly files: ReadonlyMap<string, string>;
}

// Fails and names every page that is not right.
export const buildSite = async (input: SiteInput): Promise<Site> => {
  // Loaded late, so the server never holds the Markdown parser.
  const { makeSite } = await import("./internal/build.ts");

  return makeSite(input);
};

export { drawPage, drawRefusal } from "./internal/draw.ts";
