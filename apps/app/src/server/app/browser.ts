import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

import { type Browser, SESSION_POLICY } from "../business/auth/auth.ts";
import { randomToken } from "../foundation/crypto.ts";
import type { UserId } from "../foundation/ids.ts";
import type { AppEnv } from "./env.ts";

// The project is in the name, because all ports of localhost share their cookies. The prefix makes
// them __Host-*, so a subdomain cannot set or overwrite them.
export const SESSION_COOKIE = "lugsail_session";
const LOGIN_COOKIE = "lugsail_login";
const BROWSER_COOKIE = "lugsail_browser";

// Lax: sent on the redirect back from the provider, never on cross-site subrequests.
export const cookieOptions = (maxAgeSeconds: number): CookieOptions => ({
  prefix: "host",
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
  maxAge: maxAgeSeconds,
});

export const forgetSession = (c: Context<AppEnv>): void => {
  deleteCookie(c, SESSION_COOKIE, cookieOptions(0));
  // Not "cookies": that would end a sign-in that is open in another tab.
  c.header("Clear-Site-Data", '"storage"');
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

// Hono reads other names too, and throws when it has to write one.
const cookiesWithToken = (c: Context<AppEnv>, kind: string) => {
  const prefix = `__Host-${kind}_`;

  return Object.entries(getCookie(c)).flatMap(([name, value]) => {
    const token = name.slice(prefix.length);

    return name.startsWith(prefix) && TOKEN.test(token) ? [{ token, value }] : [];
  });
};

// Each ID has its own cookie, so that two first sign-ins at once do not overwrite each other's, and
// sign-out still finds the sessions of both.
export const browserOf = (c: Context<AppEnv>): Browser => ({
  sessionToken: getCookie(c, SESSION_COOKIE, "host"),
  ids: cookiesWithToken(c, BROWSER_COOKIE).map(({ token }) => token),
});

export const rememberBrowser = (c: Context<AppEnv>): void => {
  const { ids } = browserOf(c);

  for (const id of ids.length === 0 ? [randomToken()] : ids) {
    setCookie(
      c,
      `${BROWSER_COOKIE}_${id}`,
      "1",
      cookieOptions(SESSION_POLICY.browserLifetime / 1_000),
    );
  }
};

// Browsers keep about 50 cookies for one site and may drop any of them, also the session.
const MAX_OPEN_LOGINS = 10;

const loginCookie = (state: string): string => `${LOGIN_COOKIE}_${state}`;

// Without it, an attacker could finish a sign-in of their own in the browser of someone else (login
// CSRF). Each one has its own cookie, so tabs do not disturb each other.
export const bindLogin = (c: Context<AppEnv>, state: string, now: number, maxAge: number): void => {
  const older = cookiesWithToken(c, LOGIN_COOKIE)
    .toSorted((a, b) => Number(b.value) - Number(a.value))
    .slice(MAX_OPEN_LOGINS - 1);

  for (const { token } of older) {
    deleteCookie(c, loginCookie(token), cookieOptions(0));
  }

  setCookie(c, loginCookie(state), String(now), cookieOptions(maxAge));
};

// Any other sign-in stays open.
export const takeLogin = (c: Context<AppEnv>, state: string): boolean => {
  const isBound = cookiesWithToken(c, LOGIN_COOKIE).some(({ token }) => token === state);

  if (isBound) {
    deleteCookie(c, loginCookie(state), cookieOptions(0));
  }

  return isBound;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const isSafeMethod = (c: Context<AppEnv>): boolean => SAFE_METHODS.has(c.req.method);

// CSRF defense. Older browsers send only Origin, and only on unsafe requests. A request with
// neither header is refused.
export const isSameOriginRequest = (c: Context<AppEnv>): boolean => {
  const site = c.req.header("sec-fetch-site");

  if (site !== undefined) {
    return site === "same-origin";
  }

  return c.req.header("origin") === c.env.APP_ORIGIN;
};

// After someone else signed in from another tab, the old page must not act on the new account, or
// show it. Must match client/page-user.ts.
export const isPageOf = (userId: UserId, pageUser: string | undefined): boolean =>
  pageUser === encodeURIComponent(userId);

// Open redirect defense: "//evil.example" and "/\\evil.example" fail. A control character would
// make the Location header invalid. Must match routes/signin.tsx.
export const safeReturnTo = (raw: string | undefined): string =>
  raw !== undefined && raw.length <= 512 && /^\/(?![/\\])[^\s\p{Cc}\\]*$/u.test(raw) ? raw : "/";
