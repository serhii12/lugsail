import { Schema } from "effect";
import { parse } from "yaml";

import { type Language, languageNames } from "../../language/language.ts";
import type { PostHeader, SiteInput } from "../site.ts";
import type { Image } from "./page.ts";
import { postHtml } from "./post-html.ts";

export interface Post extends Omit<PostHeader, "draft"> {
  readonly path: string;
  readonly language: Language;
  readonly markdown: string;
  readonly html: string;
  readonly image: Image | undefined;
}

const isDay = (text: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/u.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);

const Line = Schema.String.check(Schema.isPattern(/\S/u));

const Header: Schema.Codec<PostHeader> = Schema.Struct({
  title: Line,
  description: Line,
  date: Schema.String.check(Schema.makeFilter(isDay, { expected: "a day such as 2026-12-26" })),
  draft: Schema.Boolean,
});

const FILE = /^(?<name>[a-z0-9]+(?:-[a-z0-9]+)*)\/(?<language>[^/]+)\.md$/u;

const TEXT = /^---\r?\n(?<header>[^]*?)\r?\n---\r?\n(?<body>[^]*)$/u;

const placeOf = (file: string): Pick<Post, "language" | "path"> => {
  const { name = "index", language: code } = FILE.exec(file)?.groups ?? {};
  const language = languageNames.find((known) => known === code);

  // The list of posts is at /blog/index.
  if (language === undefined || name === "index") {
    throw new Error(`Name it <name>/<language>.md, with one of: ${languageNames.join(", ")}.`);
  }

  return { language, path: `/blog/${name}` };
};

const readPost = (file: string, text: string, sizeOf: SiteInput["sizeOf"]): ReadonlyArray<Post> => {
  const place = placeOf(file);
  const { header, body = "" } = TEXT.exec(text)?.groups ?? {};

  if (header === undefined) {
    throw new Error("Start it with title, description, date and draft between two lines of ---.");
  }

  const { draft, ...facts } = Schema.decodeUnknownSync(Header, {
    errors: "all",
    onExcessProperty: "error",
  })(parse(header, { schema: "core", maxAliasCount: 0 }));

  if (draft) {
    return [];
  }

  const { html, images } = postHtml(body, sizeOf);
  const markdown = `# ${facts.title}\n\n${body.trim()}\n`;

  return [{ ...facts, ...place, markdown, html, image: images[0] }];
};

// The posts to publish, newest first. `files` has the path of each file below content/blog.
export const readPosts = (
  files: ReadonlyMap<string, string>,
  sizeOf: SiteInput["sizeOf"],
): ReadonlyArray<Post> =>
  [...files]
    .flatMap(([file, text]) => {
      try {
        return readPost(file, text, sizeOf);
      } catch (error) {
        throw new Error(`The post ${file} is not right. ${String(error)}`, { cause: error });
      }
    })
    .toSorted((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
