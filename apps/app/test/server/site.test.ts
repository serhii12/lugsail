import { describe, expect, it } from "vite-plus/test";

import en from "../../messages/en.json" with { type: "json" };
import { pageProblems } from "../../src/site/internal/page-rules.ts";
import { buildSite } from "../../src/site/site.ts";

const ORIGIN = "https://site.test";

const TAKEN = "/blog/taken";

const post = (title: string, body = "Text.", more = "draft: false") =>
  `---\ntitle: "${title}"\ndescription: "About ${title}"\ndate: 2026-12-26\n${more}\n---\n\n${body}\n`;

const build = (posts: Readonly<Record<string, string>> = {}) =>
  buildSite({
    origin: ORIGIN,
    assets: { styles: ["/site/a.css"], script: "/site/a.js" },
    posts: new Map(Object.entries(posts)),
    sizeOf: (src) => ({ width: src.length, height: 10 }),
    isElsewhere: (address) => address === "/home" || address === TAKEN,
  });

// Name and value of each Open Graph tag.
const cardIn = (html = "") =>
  Object.fromEntries(
    [...html.matchAll(/<meta property="og:([^"]+)" content="([^"]*)"/gu)].map(
      ([, name = "", value = ""]) => [name, value],
    ),
  );

const alternatesIn = (html = "") =>
  [...html.matchAll(/hrefLang="([^"]+)" href="([^"]+)"/gu)].map(([, code, href]) => [code, href]);

describe("a site with posts", () => {
  it("links the translations of a page to each other, and to nothing that is not there", async () => {
    const { files, addresses } = await build({
      "note/en.md": post("Note"),
      "note/es.md": post("Nota"),
      "only/es.md": post("Solo"),
    });

    const both = [
      ["en", `${ORIGIN}/blog/note`],
      ["es", `${ORIGIN}/es/blog/note`],
      ["x-default", `${ORIGIN}/blog/note`],
    ];

    expect(alternatesIn(files.get("blog/note.html"))).toEqual(both);
    expect(alternatesIn(files.get("es/blog/note.html"))).toEqual(both);
    expect(alternatesIn(files.get("es/blog/only.html"))).toEqual([
      ["es", `${ORIGIN}/es/blog/only`],
    ]);
    expect(files.has("de/blog/note.html")).toBe(false);
    expect(files.has("de/blog/index.html")).toBe(false);

    const map = files.get("sitemap.xml") ?? "";
    const listed = [...map.matchAll(/<loc>([^<]+)<\/loc>/gu)];

    expect(listed.map(([, url]) => url)).toEqual(addresses.map((address) => ORIGIN + address));

    const entry = map.split("<url>").find((part) => part.includes(`<loc>${ORIGIN}/es/blog/note<`));
    const inMap = [...(entry ?? "").matchAll(/hreflang="([^"]+)" href="([^"]+)"/gu)];

    expect(Object.fromEntries(inMap.map(([, code, href]) => [code, href]))).toEqual(
      Object.fromEntries(both),
    );
    expect(files.get("robots.txt")).toContain(`\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  });

  it("tells search engines and link previews the address and the texts of each page", async () => {
    const { files } = await build({ "note/es.md": post("Nota") });
    const note = files.get("es/blog/note.html");

    expect(note).toContain(`<link rel="canonical" href="${ORIGIN}/es/blog/note"/>`);
    expect(cardIn(note)).toMatchObject({
      title: "Nota",
      description: "About Nota",
      url: `${ORIGIN}/es/blog/note`,
      type: "article",
    });
    expect(cardIn(files.get("index.html"))).toMatchObject({ url: `${ORIGIN}/`, type: "website" });
  });

  it("keeps a draft out of every file", async () => {
    const { files } = await build({
      "note/en.md": post("Note"),
      "plan/en.md": post("Hidden", "Hidden.", "draft: true"),
    });

    expect([...files].filter(([name, text]) => /plan|hidden/iu.test(name + text))).toEqual([]);
  });

  it("shows markup in a title as text, in the page, its data and the feed", async () => {
    const { files } = await build({ "note/en.md": post("A & </script><b>") });
    const html = files.get("blog/note.html") ?? "";

    const [, data = ""] =
      /<script type="application\/ld\+json">([^]*?)<\/script>/u.exec(html) ?? [];

    expect(html).not.toContain("<b>");
    expect(JSON.parse(data)).toMatchObject({ headline: "A & </script><b>" });
    expect(files.get("blog/feed.xml")).toContain("<title>A &amp; &lt;/script&gt;&lt;b&gt;</title>");
  });

  it("shows a script and a link that runs one as text", async () => {
    const body = '<script>x()</script> <img src=x onerror="x()"> [go](javascript:x())';
    const { files } = await build({ "note/en.md": post("Note", body) });
    const html = files.get("blog/note.html") ?? "";

    expect(html).toContain("&lt;script&gt;x()&lt;/script&gt;");
    expect(html).not.toMatch(/<script>|<img|href="javascript:/u);
  });

  it("gives an image its size, and loads only the first one at once", async () => {
    const { files } = await build({
      "note/en.md": post("Note", "![One](/1.png)\n\n![Two](/02.png)"),
    });

    const images = files.get("blog/note.html")?.match(/<img[^>]*>/gu) ?? [];

    expect(images).toHaveLength(2);
    expect(images[0]).toMatch(/alt="One".* width="6" height="10"/u);
    expect(images[0]).not.toContain("lazy");
    expect(images[1]).toContain('loading="lazy"');
    expect(files.get("blog/note.html")).toContain(`property="og:image" content="${ORIGIN}/1.png"`);
  });
});

it("has nothing of a blog when there is no post", async () => {
  const { files } = await build();

  expect([...files].filter(([name, text]) => /blog|\.rss|rss\+xml/u.test(name + text))).toEqual([]);
});

it("shows what the landing page is about, not only in its head", async () => {
  const [, body] = ((await build()).files.get("index.html") ?? "").split("<body>");

  expect(body).toContain(en.landing.description);
});

// No post can reach this: its header is refused first. Only an empty text in messages/ can, and
// `buildSite` takes no other messages.
it("refuses a written page with no description", () => {
  const page = {
    path: "/",
    language: "en",
    title: "Home",
    description: " ",
    content: null,
  } as const;

  expect(pageProblems([{ page, html: "" }], { origin: ORIGIN, isElsewhere: () => false })).toEqual([
    "/ has no description.",
  ]);
});

describe("the build stops at", () => {
  it.each([
    ["a missing title", { "a/en.md": post("  ") }, "a/en.md is not right"],
    ["a post that does not say if it is a draft", { "a/en.md": post("A", "", "") }, "draft"],
    ["a day that does not exist", { "a/en.md": post("A").replace("12-26", "02-30") }, "a day such"],
    ["a language that the app does not have", { "a/it.md": post("A") }, "de, en, es, fr, ja"],
    ["an image that says nothing", { "a/en.md": post("A", "![](/a.png)") }, "needs a text"],
    [
      "two pages with one title",
      { "a/en.md": post("A"), "b/en.md": post("A") },
      "/blog/a and /blog/b have the same title",
    ],
    [
      "two pages with one description",
      { "a/en.md": post("A"), "b/en.md": post("B").replace("About B", "About A") },
      "/blog/a and /blog/b have the same description",
    ],
    [
      "a page at an address of the app",
      { "taken/en.md": post("A") },
      "blog/taken.html hides /blog/taken of the app",
    ],
    [
      "a link to a translation that is not there",
      { "a/en.md": post("A", "[Español](/es/blog/a)") },
      "/blog/a links to /es/blog/a, which does not exist",
    ],
    [
      "a link to a draft",
      { "a/en.md": post("A", "[B](/blog/b)"), "b/en.md": post("B", "", "draft: true") },
      "/blog/a links to /blog/b, which does not exist",
    ],
  ])("%s", async (_name, posts, message) => {
    await expect(build(posts)).rejects.toThrow(message);
  });
});

it("lets a post link to itself, its neighbours and other sites", async () => {
  const links =
    "[1](#top) [2](b?x=1&y=2) [3](/home) [4](https://other.test/none) [5](mailto:a@b.test)";

  await expect(build({ "a/en.md": post("A", links), "b/en.md": post("B") })).resolves.toBeDefined();
});

it.each(["../de/blog/a", `${ORIGIN}/de/blog/a`, "//site.test/de/blog/a#top"])(
  "stops at a link to a missing page, written as %s",
  async (link) => {
    await expect(build({ "a/en.md": post("A", `[Deutsch](${link})`) })).rejects.toThrow(
      "/blog/a links to /de/blog/a, which does not exist",
    );
  },
);

it("tells an agent where the API and the MCP door are", async () => {
  const { files } = await build();
  const text = files.get("llms.txt") ?? "";
  const links = [...text.matchAll(/\]\(([^)]+)\)/gu)].map(([, to]) => to);

  expect(links.slice(-2)).toEqual([`${ORIGIN}/api/openapi.json`, `${ORIGIN}/api/actions.md`]);
  expect(text).toContain(`Model Context Protocol, at \`${ORIGIN}/mcp\``);
});
