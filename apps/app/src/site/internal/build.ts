import { createElement } from "react";

import {
  type Catalog,
  type Language,
  languageNames,
  loadCatalog,
  translatorFor,
} from "../../language/language.ts";
import { WRITTEN_PAGES } from "../pages.ts";
import type { Site, SiteAssets, SiteInput } from "../site.ts";
import { agentText } from "./agent-text.ts";
import { BlogList, BlogPost } from "./blog.tsx";
import { htmlOf } from "./draw.ts";
import { feed, llms, robots, sitemap } from "./lists.ts";
import { Missing } from "./missing.tsx";
import { PageHead } from "./page-head.tsx";
import { type DrawnPage, pageProblems } from "./page-rules.ts";
import {
  addressOf,
  feedAddressOf,
  htmlFileOf,
  markdownAddressOf,
  type SitePage,
  translationsOf,
} from "./page.ts";
import { type Post, readPosts } from "./posts.ts";

// The page that lists the posts.
const LIST = "/blog/";

type Catalogs = ReadonlyMap<Language, Catalog>;

type NamedFile = readonly [name: string, text: string];

const loadCatalogs = async (): Promise<Catalogs> =>
  new Map(
    await Promise.all(
      languageNames.map(async (language) => [language, await loadCatalog(language)] as const),
    ),
  );

const pageOfPost = (post: Post): SitePage => {
  const { path, language, title, description, date, markdown, image } = post;
  const content = createElement(BlogPost, { post });

  return { path, language, title, description, date, markdown, image, content };
};

const pagesIn = (catalog: Catalog, language: Language, posts: ReadonlyArray<Post>) => {
  const t = translatorFor(catalog);
  const mine = posts.filter((post) => post.language === language);

  const written = WRITTEN_PAGES.map(({ path, texts, Content }): SitePage => ({
    path,
    language,
    title: t(`${texts}.title`),
    description: t(`${texts}.description`),
    content: createElement(Content),
  }));

  const list: SitePage = {
    path: LIST,
    language,
    title: t("blog.title"),
    description: t("blog.description"),
    content: createElement(BlogList, { posts: mine }),
  };

  return [...written, ...(mine.length === 0 ? [] : [list, ...mine.map(pageOfPost)])];
};

const drawAll = (
  pages: ReadonlyArray<SitePage>,
  catalogs: Catalogs,
  { origin, assets }: SiteInput,
): ReadonlyArray<DrawnPage> =>
  pages.map((page) => {
    const { language } = page;
    const catalog = catalogs.get(language)!;
    const siteName = catalog.messages.app.name;
    const hasBlog = pages.some((other) => other.language === language && other.path === LIST);

    const html = htmlOf({
      catalog,
      assets,
      title: page.title,
      description: page.description,
      name: addressOf(page),
      head: createElement(PageHead, { page, pages, origin, siteName }),
      links: {
        home: addressOf({ language, path: "/" }),
        blog: hasBlog ? addressOf({ language, path: LIST }) : undefined,
      },
      translations: translationsOf(page, pages),
      children: page.content,
    });

    return { page, html };
  });

const filesOf = ({ page, html }: DrawnPage): ReadonlyArray<NamedFile> => {
  const address = addressOf(page);

  return [
    [htmlFileOf(address), html],
    [markdownAddressOf(address).slice(1), page.markdown ?? agentText(html)],
  ];
};

const missingIn = (language: Language, catalog: Catalog, assets: SiteAssets): NamedFile => {
  const home = addressOf({ language, path: "/" });

  return [
    `${home.slice(1)}404.html`,
    htmlOf({
      catalog,
      assets,
      title: catalog.messages.notFound.title,
      children: createElement(Missing, { home }),
    }),
  ];
};

const feedsOf = (pages: ReadonlyArray<SitePage>, origin: string): ReadonlyArray<NamedFile> =>
  pages.flatMap((list): ReadonlyArray<NamedFile> => {
    const { language } = list;
    const posts = pages.filter((page) => page.language === language && page.date !== undefined);

    return list.path === LIST
      ? [[feedAddressOf(language).slice(1), feed(list, posts, origin)]]
      : [];
  });

export const makeSite = async (input: SiteInput): Promise<Site> => {
  const { origin, assets } = input;
  const posts = readPosts(input.posts, input.sizeOf);
  const catalogs = await loadCatalogs();
  const pages = [...catalogs].flatMap(([language, catalog]) => pagesIn(catalog, language, posts));
  const drawn = drawAll(pages, catalogs, input);
  const problems = pageProblems(drawn, input.isElsewhere);

  if (problems.length > 0) {
    throw new Error(`The public pages are not right.\n${problems.join("\n")}`);
  }

  const { app, landing } = catalogs.get("en")!.messages;

  return {
    addresses: pages.map(addressOf),
    files: new Map([
      ...drawn.flatMap(filesOf),
      ...[...catalogs].map(([language, catalog]) => missingIn(language, catalog, assets)),
      ...feedsOf(pages, origin),
      ["robots.txt", robots(origin)],
      ["sitemap.xml", sitemap(pages, origin)],
      ["llms.txt", llms(pages, { name: app.name, description: landing.description, origin })],
    ]),
  };
};
