import * as stylex from "@stylexjs/stylex";
import MarkdownIt, { type Token } from "markdown-it";

import { color, font, radius, space } from "../../client/styles/tokens.stylex.ts";
import { layout } from "../../client/ui/layout.ts";
import type { SiteInput } from "../site.ts";
import type { Image } from "./page.ts";

const styles = stylex.create({
  heading: { fontSize: font.size24, lineHeight: 1.25, paddingBlockStart: space.s4 },
  subheading: { fontSize: font.size20, lineHeight: 1.3, paddingBlockStart: space.s3 },
  list: { margin: 0, paddingInlineStart: space.s5 },
  image: { borderRadius: radius.card, height: "auto", maxWidth: "100%" },
  code: { fontFamily: font.mono, fontSize: font.size14 },
  block: {
    backgroundColor: color.sunken,
    borderRadius: radius.control,
    display: "block",
    fontFamily: font.mono,
    fontSize: font.size14,
    overflowX: "auto",
    padding: space.s4,
  },
  quote: { color: color.ink2, margin: 0, paddingInlineStart: space.s4 },
});

// By the kind of a part or by its tag. A block of code has the tag of code in a line.
const STYLES = new Map<string, stylex.StyleXStyles>([
  ["h2", styles.heading],
  ["h3", styles.subheading],
  ["ul", styles.list],
  ["ol", styles.list],
  ["blockquote", styles.quote],
  ["fence", styles.block],
  ["code_block", styles.block],
  ["code", styles.code],
  ["img", styles.image],
  ["a", layout.link],
]);

interface PostHtml {
  readonly html: string;
  readonly images: ReadonlyArray<Image>;
}

const inside = (blocks: ReadonlyArray<Token>): ReadonlyArray<Token> =>
  blocks.flatMap((block) => [block, ...(block.children ?? [])]);

const addStyle = (token: Token): void => {
  const style = STYLES.get(token.type) ?? STYLES.get(token.tag);

  if (token.nesting >= 0 && style !== undefined) {
    token.attrSet("class", stylex.props(style).className ?? "");
  }
};

const addSize = (token: Token, sizeOf: SiteInput["sizeOf"]): Image => {
  const src = String(token.attrGet("src"));

  if (token.content.trim() === "") {
    throw new Error(`The image ${src} needs a text that says what it shows: ![text](${src}).`);
  }

  const { width, height } = sizeOf(src);

  token.attrSet("width", String(width));
  token.attrSet("height", String(height));

  return { src, width, height };
};

// HTML in the text stays text, and a link that runs a script stays text too: both are how
// markdown-it works with `html` off.
export const postHtml = (markdown: string, sizeOf: SiteInput["sizeOf"]): PostHtml => {
  const parser = new MarkdownIt({ html: false });
  const blocks = parser.parse(markdown, {});
  const tokens = inside(blocks);
  const pictures = tokens.filter(({ type }) => type === "image");

  tokens.forEach(addStyle);

  // The first one is often the largest thing on the screen, so it does not wait.
  for (const late of pictures.slice(1)) {
    late.attrSet("loading", "lazy");
  }

  const images = pictures.map((picture) => addSize(picture, sizeOf));

  return { html: parser.renderer.render(blocks, parser.options, {}), images };
};
