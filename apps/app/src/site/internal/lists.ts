import { type Language, languageNames } from "../../language/language.ts";
import {
  addressOf,
  feedAddressOf,
  markdownAddressOf,
  nameOfLanguage,
  type SitePage,
  translationsOf,
} from "./page.ts";

const xml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export const robots = (origin: string): string =>
  `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;

export const sitemap = (pages: ReadonlyArray<SitePage>, origin: string): string => {
  const entries = pages.map((page) => {
    const others = translationsOf(page, pages).flatMap((other) => {
      const href = xml(origin + addressOf(other));
      const codes = other.language === "en" ? ["en", "x-default"] : [other.language];

      return codes.map(
        (code) => `\n    <xhtml:link rel="alternate" hreflang="${code}" href="${href}"/>`,
      );
    });

    return `  <url>\n    <loc>${xml(origin + addressOf(page))}</loc>${others.join("")}\n  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.join("\n")}
</urlset>
`;
};

// `list` is the page that lists the posts.
export const feed = (list: SitePage, posts: ReadonlyArray<SitePage>, origin: string): string => {
  const items = posts.map((post) => {
    const url = xml(origin + addressOf(post));

    return `    <item>
      <title>${xml(post.title)}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <pubDate>${new Date(post.date ?? "").toUTCString()}</pubDate>
      <description>${xml(post.description)}</description>
    </item>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(list.title)}</title>
    <link>${xml(origin + addressOf(list))}</link>
    <description>${xml(list.description)}</description>
    <language>${list.language}</language>
    <atom:link href="${xml(origin + feedAddressOf(list.language))}" rel="self" type="application/rss+xml"/>
${items.join("\n")}
  </channel>
</rss>
`;
};

interface About {
  readonly name: string;
  readonly description: string;
  readonly origin: string;
}

// The list for agents, in the form of llmstxt.org. Each link goes to the Markdown of a page.
export const llms = (
  pages: ReadonlyArray<SitePage>,
  { name, description, origin }: About,
): string => {
  const section = (language: Language): ReadonlyArray<string> => {
    const lines = pages.flatMap((page) => {
      const address = origin + markdownAddressOf(addressOf(page));

      return page.language === language
        ? [`- [${page.title}](${address}): ${page.description}`]
        : [];
    });

    return lines.length === 0 ? [] : [`## ${nameOfLanguage(language)}\n\n${lines.join("\n")}`];
  };

  const english = languageNames.toSorted((a, b) => Number(b === "en") - Number(a === "en"));

  // For an agent that calls the app.
  const api = [
    "## API",
    `- [OpenAPI document](${origin}/api/openapi.json): Every action, with its fields and its refusals.`,
    `- [Actions](${origin}/api/actions.md): The actions in short, and what each code of a refusal means.`,
    "",
    // No link, because the door answers no GET.
    `The same actions are tools of the Model Context Protocol, at \`${origin}/mcp\`.`,
  ].join("\n");

  return `${[`# ${name}`, `> ${description}`, ...english.flatMap(section), api].join("\n\n")}\n`;
};
