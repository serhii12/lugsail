import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IntlProvider, useTranslations } from "use-intl";

import { color, font, space } from "../../client/styles/tokens.stylex.ts";
import { layout } from "../../client/ui/layout.ts";
import { Page } from "../../client/ui/primitives.tsx";
import { type Catalog, typedTexts } from "../../language/language.ts";
import type { SiteAssets } from "../site.ts";
import { addressOf, nameOfLanguage, type SitePage } from "./page.ts";

const styles = stylex.create({
  languages: {
    borderTopColor: color.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    fontSize: font.size14,
    paddingBlockStart: space.s4,
  },
  // Large enough to tap.
  link: { paddingBlock: space.s2 },
});

const Languages = ({ pages }: { readonly pages: ReadonlyArray<SitePage> }) => {
  const t = useTranslations("app");

  return (
    <nav aria-label={t("languages")} {...stylex.props(layout.row, styles.languages)}>
      {pages.map((page) => (
        <a
          key={page.language}
          href={addressOf(page)}
          hrefLang={page.language}
          lang={page.language}
          {...stylex.props(layout.link, styles.link)}
        >
          {nameOfLanguage(page.language)}
        </a>
      ))}
    </nav>
  );
};

interface SiteLinksProps {
  readonly home: string;
  readonly blog: string | undefined;
}

const SiteLinks = ({ home, blog }: SiteLinksProps) => {
  const t = useTranslations();

  return (
    <nav aria-label={t("app.name")} {...stylex.props(layout.row)}>
      <a href={home} {...stylex.props(layout.link, styles.link)}>
        {t("app.name")}
      </a>
      {blog === undefined ? null : (
        <a href={blog} {...stylex.props(layout.link, styles.link)}>
          {t("blog.title")}
        </a>
      )}
    </nav>
  );
};

const localeOf = (language: string): string => {
  const { region } = new Intl.Locale(language).maximize();

  return `${language}_${region}`;
};

interface DocumentProps {
  readonly catalog: Catalog;
  readonly assets: SiteAssets;
  readonly title: string;
  readonly description?: string;
  // What the page reports as its name. Without one, it reports nothing.
  readonly name?: string;
  readonly head?: ReactNode;
  readonly links?: SiteLinksProps;
  readonly translations?: ReadonlyArray<SitePage>;
  readonly children: ReactNode;
}

// A public page. It is finished HTML: nothing of React reaches the reader.
export const Document = ({
  catalog,
  assets,
  title,
  description,
  name,
  head,
  links,
  translations,
  children,
}: DocumentProps) => (
  <html lang={catalog.language}>
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="color-scheme" content="light dark" />
      <title>{title}</title>
      <meta property="og:title" content={title} />
      <meta property="og:site_name" content={catalog.messages.app.name} />
      <meta property="og:locale" content={localeOf(catalog.language)} />
      {description === undefined ? null : (
        <>
          <meta name="description" content={description} />
          <meta property="og:description" content={description} />
        </>
      )}
      {head}
      <link rel="icon" href="data:," />
      {assets.styles.map((href) => (
        <link key={href} rel="stylesheet" href={href} />
      ))}
      {name === undefined ? null : <script type="module" src={assets.script} data-page={name} />}
    </head>
    <body>
      <IntlProvider
        locale={catalog.language}
        messages={typedTexts(catalog.messages)}
        timeZone="UTC"
      >
        <Page>
          {links === undefined ? null : <SiteLinks {...links} />}
          {children}
          {translations === undefined || translations.length < 2 ? null : (
            <Languages pages={translations} />
          )}
        </Page>
      </IntlProvider>
    </body>
  </html>
);
