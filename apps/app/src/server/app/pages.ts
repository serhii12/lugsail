import { type Context, Hono } from "hono";
import { assets } from "virtual:site";

import { type DataPage, drawPage, drawRefusal } from "../../site/site.ts";
import type { AppEnv } from "./env.ts";
import { middleware } from "./middleware/known.ts";
import { rateLimit } from "./middleware/rate-limit.ts";

// Like the policy of the built pages, and shut for everything that such a page does not need.
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
  "upgrade-insecure-requests",
].join("; ");

// Outermost, so that a refusal of the limit or the action is a page too.
const asPage = middleware(async (c, next) => {
  await next();

  const { status, headers } = c.res;
  const page = c.var.page;

  const html = await (page === undefined ? drawRefusal(status, assets) : drawPage(page, assets));
  const response = new Response(html, { status, headers });

  response.headers.set("Content-Type", "text/html; charset=utf-8");
  response.headers.set("Content-Security-Policy", POLICY);
  response.headers.set("X-Robots-Tag", "noindex");
  response.headers.set("Cache-Control", "no-store");
  c.res = undefined;
  c.res = response;
}, "public");

// The place for a page made from data, such as /r?id=<id>. Give it a `get("/")` that runs a public
// action with `serve`, takes the ID with `query`, and answers with `showPage`. The start-up refuses an
// ID in the path. The page reads no cookie, and the limit counts by IP.
export const pagesAt = (path: `/${string}`) =>
  new Hono<AppEnv>()
    .basePath(path)
    .use(asPage)
    .use(rateLimit("pages", (env) => env.API_LIMITER));

export const showPage = (c: Context<AppEnv>, page: DataPage) => {
  c.set("page", page);

  return c.body(null, 200);
};
