import { Effect } from "effect";

import { loadCatalog, type MessageKey } from "../../../../language/language.ts";
import { StepFailed } from "../../jobs/jobs.ts";
import type { EmailKind, Written } from "../email.ts";
import { textOf } from "./text.ts";

interface Address {
  readonly from: string;
  readonly replyTo: string | null;
  readonly origin: string;
}

export interface AnyMail {
  readonly to: string;
  readonly values: Readonly<Record<string, string>>;
  readonly path?: string | undefined;
  readonly morePaths?: ReadonlyArray<string> | undefined;
}

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

// The one way into the HTML. Every text goes through it whole, with its values.
const escaped = (text: string): string =>
  text.replaceAll(/[&<>"']/gu, (character) => ESCAPES.get(character) ?? "");

// Quotes for a name such as "Harbor, Inc.", where a comma would start a second address.
const displayName = (name: string): string =>
  /^[\p{L}\p{N} '&-]+$/u.test(name) ? name : JSON.stringify(name);

// A path such as //other.example would leave the app.
const addressIn = (origin: string, path: string): Effect.Effect<string, StepFailed> => {
  const url = URL.canParse(path, origin) ? new URL(path, origin) : null;

  return url?.origin === new URL(origin).origin
    ? Effect.succeed(url.href)
    : Effect.fail(new StepFailed({ outcome: "give-up", code: "mail-link-leaves-app" }));
};

export const writeMail = (
  { from, replyTo, origin }: Address,
  { subject, paragraphs, link }: EmailKind,
  { to, values, path, morePaths = [] }: AnyMail,
): Effect.Effect<Written, StepFailed> =>
  Effect.gen(function* () {
    const catalog = yield* Effect.promise(() => loadCatalog("en"));
    const say = (key: MessageKey) => textOf(catalog, key, values);
    const title = say(subject).replaceAll(/\s+/gu, " ");
    const lines = paragraphs.map(say);
    const button = link === undefined ? null : say(link);

    const hrefs =
      button === null
        ? []
        : yield* Effect.forEach([path ?? "", ...morePaths], (each) => addressIn(origin, each));

    const links = hrefs.map((href) => ({ href, text: button ?? "" }));

    const body = [
      ...lines.map((line) => `<p>${escaped(line)}</p>`),
      ...links.map(({ href, text }) => `<p><a href="${escaped(href)}">${escaped(text)}</a></p>`),
    ];

    return {
      from: `${displayName(catalog.messages.app.name)} <${from}>`,
      replyTo,
      to,
      subject: title,
      text: [...lines, ...links.map(({ href, text }) => `${text}: ${href}`)].join("\n\n"),
      html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escaped(title)}</title></head><body>${body.join("")}</body></html>`,
    };
  });
