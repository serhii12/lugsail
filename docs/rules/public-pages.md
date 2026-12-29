# Public pages

A landing page, a blog, and pages made from data. A reader, a search engine, a link preview and an agent all get finished HTML. The only script is a small one that reports the view.

`src/site/site.ts` says how each kind is declared and what the build makes. Everything behind it is in `src/site/internal/`.

## Add a page

1. Write a component in `src/site/`, as `landing.tsx` is. Use the parts of `client/ui/`. It runs only in the build, so it has no state, no effects and no click handlers.
2. Add a group with `title` and `description` to every file in `messages/`.
3. Add the page to `src/site/pages.ts`. It is built in every language.

A page that needs state, such as a form, is a route of the app. Add it to `client/routes/` and link to it with an ordinary link. After a new route, add it to `app/routes/client-routes.ts`: the types ask for it.

## Name, address and support

Never write one of these a second time. The pages and the mails read the same three places:

- The name of the product is `app.name` in `messages/`.
- The public address is `PRODUCTION_ORIGIN` in `settings.ts`.
- The support address is `SUPPORT_EMAIL` in `settings.ts`. A contact or legal page imports it. It is `null` until you set it.

## Add a post

Write `content/blog/<name>/<language>.md`:

```md
---
title: How to pick paper for a fountain pen
description: Three things to check before you buy.
date: 2026-12-26
draft: true
---

The text. Start headings at ##, because the title is the #.
```

- Only a post with `draft: false` is published. A draft is in no page, no list and no address.
- A translation is one more file in the same folder. A language without one has no page and no link.
- HTML shows as text. For a picture, put a PNG, JPEG or WebP in the folder "public" of `apps/app`, and add it as Markdown does: a text that says what it shows, and an address that starts with a slash. The build adds its size.

With no `content/blog`, nothing about a blog is built.

## Add a page made from data

For a result that a person shares, such as `/r?id=<id>`:

1. Declare a public action that takes a `PublicId`. Its `output` is all that the page can show.
2. Make the pages with `pagesAt("/r").get("/", serve(action, { query: { id: String }, … }))` and answer with `showPage`, both from `app/pages.ts`. Add them to `pages` in `createApp`, in `app/app.ts`.
3. Add `"/r"` to `SERVER_PATHS` in `hosting/host.ts`.

Keep the ID in the query string, never in the path. Whoever has the ID can read the page, and traces and logs can keep the path of a request.

<!-- only: cloudflare -->

Cloudflare stores the [path of every request](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/) in its traces. It has no setting to leave out a path. [`redactQueryString`](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) leaves out the query string, in traces and logs.

<!-- end -->

<!-- only: own-server -->

The app puts neither in its traces and its log. kamal-proxy has a log of its own with the path and the query of each request, so give nobody that log who may not see the shared pages.

<!-- end -->

When the action refuses, the page shows the text of the code in `messages/`, in the language of the reader's browser. For `not-paid` it also links to Checkout, as long as the order can still be paid. `order-closed` is for an order that was refunded, is in dispute or has expired, and has no link. Only a real failure says that something broke.

`src/server/e2e/result-page.tsx` is a complete example. Such a page is never cached, never in a search engine and has the rate limit of the API.

## Report an event

Add its name to `src/site/names.ts`. Put `{...reports("name")}` on a link or button of a public page, or call `reportEvent` in the app. The server refuses a name or a page that it does not know, so no ID and no typed word reaches the log.

## Write for a person first

- Say in the first lines what the reader gets and for whom. Answer the question of the title before anything else.
- One page answers one question. The title says which, in the words that a person would search for.
- Write what you know first-hand: a number you measured, a picture you took, a mistake you made. Name your sources.
- The description is one or two sentences that make the right person click.
- Link to the next useful page, with words that say what is there.
- Translate only what someone will read and correct.

Do not make many pages to catch searches. Google calls it [scaled content abuse](https://developers.google.com/search/docs/essentials/spam-policies#scaled-content) when many pages exist mainly to rank and help nobody, whether a person or an AI wrote them, and it can remove the whole site.

## What the build makes

For each page: HTML, a Markdown copy at the same address with `.md`, a canonical address, links between its languages and tags for link previews. For the site: `sitemap.xml`, `robots.txt`, `llms.txt` for agents, a 404 page for each language, and a feed for each language with posts.

`hosting/host.ts` says what a host has to do with these files. `hosting/headers.ts` has their headers. A browser keeps a file with a hash in its name for a year, so a file of your own in the `public` folder of the app may not have a name in `site/` or `assets/` that ends in a dash and eight letters or digits: `test/server/public-files.test.ts` holds this.

<!-- only: cloudflare -->

`hosting/cloudflare/build.ts` tells Cloudflare.

<!-- end -->

<!-- only: own-server -->

`hosting/own-server/static-files.ts` sends them.

<!-- end -->

## What holds each part

| Not allowed                                                             | Held by                                    |
| ----------------------------------------------------------------------- | ------------------------------------------ |
| A page with no title or description, or two with the same in a language | The build                                  |
| A link to a page, post or translation that is not there                 | The build                                  |
| A post with a wrong header, day or language, or without `draft`         | The build                                  |
| A picture with no size or no text, or a first picture that loads late   | The build                                  |
| A public page at an address of the app                                  | The build                                  |
| More than 1 kB of script on a public page                               | `scripts/bundle-budget.ts`                 |
| The `PublicId` of a public page or API route in its path                | The start-up of the server                 |
| Traces and logs that keep the query string                              | `vp run deploy:check`                      |
| A name of an event that is not on the list                              | Types, and the server                      |
| A field that is not public, or an ID, in a page made from data          | `test/server/pages.test.ts` and the action |
| A page that breaks the CSP or needs JavaScript                          | `e2e/site.spec.ts`                         |

Review only: whether a page is useful, and whether a translation is good.
