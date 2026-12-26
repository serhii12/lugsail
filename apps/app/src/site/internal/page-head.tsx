import {
  addressOf,
  feedAddressOf,
  markdownAddressOf,
  type SitePage,
  translationsOf,
} from "./page.ts";

interface PageHeadProps {
  readonly page: SitePage;
  readonly pages: ReadonlyArray<SitePage>;
  readonly origin: string;
  readonly siteName: string;
}

const postData = ({ page, origin, siteName }: PageHeadProps): string =>
  JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: page.title,
    description: page.description,
    datePublished: page.date,
    inLanguage: page.language,
    mainEntityOfPage: origin + addressOf(page),
    author: { "@type": "Organization", name: siteName, url: `${origin}/` },
    image: page.image === undefined ? undefined : origin + page.image.src,
  }).replaceAll("<", String.raw`\u003c`);

// What search engines, link previews and agents read about a page of the site.
export const PageHead = (props: PageHeadProps) => {
  const { page, pages, origin } = props;
  const address = addressOf(page);
  const translations = translationsOf(page, pages);
  const english = translations.find(({ language }) => language === "en");

  return (
    <>
      <link rel="canonical" href={origin + address} />
      {translations.map((other) => (
        <link
          key={other.language}
          rel="alternate"
          hrefLang={other.language}
          href={origin + addressOf(other)}
        />
      ))}
      {english === undefined ? null : (
        <link rel="alternate" hrefLang="x-default" href={origin + addressOf(english)} />
      )}
      <link rel="alternate" type="text/markdown" href={origin + markdownAddressOf(address)} />
      {page.path.startsWith("/blog/") ? (
        <link
          rel="alternate"
          type="application/rss+xml"
          href={origin + feedAddressOf(page.language)}
        />
      ) : null}
      <meta property="og:type" content={page.date === undefined ? "website" : "article"} />
      <meta property="og:url" content={origin + address} />
      {page.image === undefined ? null : (
        <>
          <meta property="og:image" content={origin + page.image.src} />
          <meta property="og:image:width" content={String(page.image.width)} />
          <meta property="og:image:height" content={String(page.image.height)} />
        </>
      )}
      {page.date === undefined ? null : (
        <script type="application/ld+json">{postData(props)}</script>
      )}
    </>
  );
};
