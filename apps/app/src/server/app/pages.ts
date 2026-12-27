import { Option, Schema } from "effect";
import { type Context, Hono } from "hono";
import { assets } from "virtual:site";

import { pickLanguage } from "../../language/language.ts";
import { type DataPage, drawPage, drawRefusal } from "../../site/site.ts";
import { Orders, type WayToPay } from "../business/orders/orders.ts";
import type { AppEnv } from "./env.ts";
import { middleware } from "./middleware/known.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { runEffect } from "./run-effect.ts";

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

const decodeProblem = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String })),
);

// The order of the header, which is the order of the reader's choice in every browser.
const languagesOf = (c: Context<AppEnv>): ReadonlyArray<string> =>
  (c.req.header("accept-language") ?? "")
    .split(",")
    .map((entry) => entry.split(";")[0]?.trim() ?? "");

const PAY_NOWHERE: WayToPay = { isOpen: true, payAt: null };

// When it breaks, the page only says that the order is not paid.
const wayToPayOf = async (c: Context<AppEnv>): Promise<WayToPay> => {
  const { unpaidOrder: id } = c.var;

  return id === undefined
    ? PAY_NOWHERE
    : runEffect(
        c,
        Orders.use((orders) => orders.wayToPay(id)),
      ).catch(() => {
        c.var.event.set("pay_at_failed", true);

        return PAY_NOWHERE;
      });
};

const codeOf = async (response: Response): Promise<string> =>
  Option.getOrNull(decodeProblem(await response.text()))?.code ?? "unknown";

// Outermost, so that a refusal of the limit or the action is a page too.
const asPage = middleware(async (c, next) => {
  await next();

  const { status, headers } = c.res;
  const page = c.var.page;

  const { isOpen, payAt } = await wayToPayOf(c);

  // It was paid or closed while this page was made, so the page is made again.
  if (!isOpen) {
    const { pathname, search } = new URL(c.req.url);

    c.res = undefined;
    c.res = new Response(null, {
      status: 303,
      headers: { Location: `${pathname}${search}`, "Cache-Control": "no-store" },
    });

    return;
  }

  const html = await (page === undefined
    ? drawRefusal(
        { status, code: await codeOf(c.res), payAt, language: pickLanguage(languagesOf(c)) },
        assets,
      )
    : drawPage(page, assets));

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
