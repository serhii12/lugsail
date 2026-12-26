// app: rules for browser requests that carry cookies.
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

import type { UserId } from "../foundation/ids.ts";
import type { AppEnv } from "./env.ts";

// The project is in the name, because all ports of localhost share their cookies.
// The "host" prefix names them __Host-*: Secure, Path=/, no Domain. A subdomain cannot
// set or overwrite them.
export const SESSION_COOKIE = "lugsail_session";
const LOGIN_COOKIE = "lugsail_login";

// HttpOnly: page scripts cannot read them. SameSite=Lax: sent on top-level navigation
// (the IdP redirect back), never on cross-site subrequests.
export const cookieOptions = (maxAgeSeconds: number): CookieOptions => ({
  prefix: "host",
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
  maxAge: maxAgeSeconds,
});

// Browsers keep about 50 cookies for one site and may drop any of them, also the session.
const MAX_OPEN_LOGINS = 10;

const loginCookie = (state: string): string => `${LOGIN_COOKIE}_${state}`;

// Binds a sign-in to this browser. Without it, an attacker could finish a sign-in of their own in
// the browser of someone else (login CSRF). Each one has its own cookie, so tabs do not disturb
// each other.
export const bindLogin = (c: Context<AppEnv>, state: string, now: number, maxAge: number): void => {
  const prefix = `__Host-${loginCookie("")}`;

  const older = Object.entries(getCookie(c))
    .filter(([name]) => name.startsWith(prefix))
    .toSorted(([, a], [, b]) => Number(b) - Number(a))
    .slice(MAX_OPEN_LOGINS - 1);

  for (const [name] of older) {
    deleteCookie(c, loginCookie(name.slice(prefix.length)), cookieOptions(0));
  }

  setCookie(c, loginCookie(state), String(now), cookieOptions(maxAge));
};

// Says whether this browser started the sign-in, and forgets it. Any other sign-in stays open.
export const takeLogin = (c: Context<AppEnv>, state: string): boolean => {
  const isBound = getCookie(c, loginCookie(state), "host") !== undefined;

  if (isBound) {
    deleteCookie(c, loginCookie(state), cookieOptions(0));
  }

  return isBound;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const isSafeMethod = (c: Context<AppEnv>): boolean => SAFE_METHODS.has(c.req.method);

// CSRF defense for cookie requests. Browsers send Sec-Fetch-Site on every request. Older
// ones send Origin on unsafe requests. A request with neither is refused.
export const isSameOriginRequest = (c: Context<AppEnv>): boolean => {
  const site = c.req.header("sec-fetch-site");

  if (site !== undefined) {
    return site === "same-origin";
  }

  return c.req.header("origin") === c.env.APP_ORIGIN;
};

// Says whether the page that sent this was loaded for this user. After someone else signed in from
// another tab, the old page must not act on the new account, or show it. Must match client/page-user.ts.
export const isPageOf = (userId: UserId, pageUser: string | undefined): boolean =>
  pageUser === encodeURIComponent(userId);

// Open redirect defense: only a path on this origin. "//evil.com" and "/\\evil.com" fail.
// A control character would make the Location header invalid, after the session has started.
// The client has the same pattern in routes/signin.tsx.
export const safeReturnTo = (raw: string | undefined): string =>
  raw !== undefined && raw.length <= 512 && /^\/(?![/\\])[^\s\p{Cc}\\]*$/u.test(raw) ? raw : "/";
