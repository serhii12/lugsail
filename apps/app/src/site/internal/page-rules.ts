import type { SiteInput } from "../site.ts";
import { addressOf, htmlFileOf, type SitePage } from "./page.ts";

export interface DrawnPage {
  readonly page: SitePage;
  readonly html: string;
}

// The languages apart: a name such as a brand can be the same in two of them.
const repeated = (
  pages: ReadonlyArray<SitePage>,
  field: "title" | "description",
): ReadonlyArray<string> =>
  [...Map.groupBy(pages, (page) => `${page.language} ${page[field].trim()}`).values()].flatMap(
    (same) =>
      same.length > 1
        ? [`${same.map(addressOf).join(" and ")} have the same ${field}. Give each its own.`]
        : [],
  );

const missing = (page: SitePage): ReadonlyArray<string> =>
  (["title", "description"] as const).flatMap((field) =>
    page[field].trim() === "" ? [`${addressOf(page)} has no ${field}.`] : [],
  );

const imageProblems = ({ page, html }: DrawnPage): ReadonlyArray<string> => {
  const images = [...html.matchAll(/<img\b[^>]*>/gu)].map(([image]) => image);
  const isLate = images[0]?.includes('loading="lazy"') === true;

  const absent = images.flatMap((image) =>
    ["width", "height", "alt"].flatMap((name) =>
      image.includes(` ${name}="`)
        ? []
        : [`${addressOf(page)} has an image with no ${name}: ${image}`],
    ),
  );

  return isLate
    ? [...absent, `${addressOf(page)} loads its first image late. Remove loading="lazy".`]
    : absent;
};

// Reads each link as a browser does, from the address of its page. Other sites are not checked.
const linkProblems = (
  { page, html }: DrawnPage,
  origin: string,
  exists: (address: string) => boolean,
): ReadonlyArray<string> =>
  [...html.matchAll(/<a\b[^>]*? href="([^"]*)"/gu)].flatMap(([, href = ""]) => {
    const target = URL.parse(href.replaceAll("&amp;", "&"), origin + addressOf(page));

    return target !== null && (target.origin !== origin || exists(target.pathname))
      ? []
      : [`${addressOf(page)} links to ${target?.pathname ?? href}, which does not exist.`];
  });

// Everything that is wrong with the pages of the site. `isElsewhere` knows the addresses of the app
// and of the files in public/.
export const pageProblems = (
  drawn: ReadonlyArray<DrawnPage>,
  { origin, isElsewhere }: Pick<SiteInput, "origin" | "isElsewhere">,
): ReadonlyArray<string> => {
  const pages = drawn.map(({ page }) => page);
  const addresses = new Set(pages.map(addressOf));

  return [
    ...pages.flatMap(missing),
    ...repeated(pages, "title"),
    ...repeated(pages, "description"),
    ...drawn.flatMap(imageProblems),
    ...drawn.flatMap((one) =>
      linkProblems(one, origin, (address) => addresses.has(address) || isElsewhere(address)),
    ),
    ...[...addresses].flatMap((address) =>
      isElsewhere(address) ? [`${htmlFileOf(address)} hides ${address} of the app.`] : [],
    ),
  ];
};
