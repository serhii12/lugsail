// app: browser login with OpenID Connect. Browser navigations, not API calls, so these
// routes are not part of AppType. The server keeps every token. The browser gets only
// an HttpOnly session cookie.
//
// /auth/login     -> stores state, nonce and PKCE verifier, redirects to the IdP
// /auth/callback  -> checks the state cookie, exchanges the code, starts a session
// /auth/logout    -> same-origin POST only, ends the session
import { Effect, Option, Predicate } from "effect";
import { type Context, Hono } from "hono";
import { setCookie } from "hono/cookie";

import type { HostEnv } from "../../../../hosting/host.ts";
import { Auth, type AuthContract, SESSION_POLICY } from "../../business/auth/auth.ts";
import { TenantStore } from "../../business/tenants/tenants.ts";
import {
  bindLogin,
  browserOf,
  cookieOptions,
  forgetSession,
  isPageOf,
  isSameOriginRequest,
  rememberBrowser,
  safeReturnTo,
  SESSION_COOKIE,
  takeLogin,
} from "../browser.ts";
import type { AppEnv } from "../env.ts";
import { middleware } from "../middleware/known.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import type { IdentityProvider } from "../oidc.ts";
import { problems } from "../problem.ts";
import { runEffect } from "../run-effect.ts";
import { signInEnv } from "../sign-in-env.ts";
import { userOf } from "../user-of.ts";

const SIGN_IN_PATH = "/signin";

const seconds = (milliseconds: number): number => Math.floor(milliseconds / 1_000);

// The reason goes to the log. The browser learns only that sign-in failed.
const signInFailed = (c: Context<AppEnv>, reason: string) => {
  c.var.event.set("auth_error", reason);

  return c.redirect(`${SIGN_IN_PATH}?error=${reason === "expired" ? "expired" : "failed"}`, 303);
};

const withAuth = <A>(c: Context<AppEnv>, use: (auth: AuthContract) => Effect.Effect<A>) =>
  runEffect(c, Auth.use(use));

// Both checks run before the limit, so that another site cannot use up the limit of its visitors.
// A picture or a frame there could also push out the sign-ins that are open here. Old browsers do not
// send this header.
const onlyAsPage = middleware(async (c, next) => {
  if ((c.req.header("sec-fetch-dest") ?? "document") !== "document") {
    c.var.event.set("auth_error", "not_a_page");

    return problems.forbidden(c);
  }

  return next();
});

const onlyFromThisSite = middleware(async (c, next) => {
  if (!isSameOriginRequest(c)) {
    c.var.event.set("auth_error", "cross_site");

    return problems.forbidden(c);
  }

  return next();
});

const limitSignIn = rateLimit("auth", (env) => env.AUTH_LIMITER);

// Counted apart, so that sign-ins never stop a sign-out.
const limitSignOut = rateLimit("sign-out", (env) => env.AUTH_LIMITER);

const signOut = async (c: Context<AppEnv>) => {
  const browser = browserOf(c);
  const { sessionToken } = browser;

  if (sessionToken !== undefined) {
    const { "page-user": pageUser } = await c.req.parseBody();
    const principal = await withAuth(c, (auth) => auth.resolveSession(sessionToken));

    if (
      Option.isSome(principal) &&
      !(Predicate.isString(pageUser) && isPageOf(principal.value.userId, pageUser))
    ) {
      c.var.event.set("auth_error", "session_changed");

      // The other account stays signed in, so the page has to say it.
      return c.redirect(`${SIGN_IN_PATH}?error=session-changed`, 303);
    }
  }

  await withAuth(c, (auth) => auth.endSessions(browser));

  forgetSession(c);

  return c.redirect(SIGN_IN_PATH, 303);
};

export const authRoutes = (identityProvider: (env: HostEnv) => IdentityProvider) =>
  new Hono<AppEnv>()
    .get("/login", onlyAsPage, limitSignIn, async (c) => {
      const attempt = await withAuth(c, (auth) =>
        auth.beginLogin(safeReturnTo(c.req.query("returnTo"))),
      );

      const url = await identityProvider(c.env).authorizationUrl(attempt, c.var.signal);

      rememberBrowser(c);
      bindLogin(c, attempt.state, Date.now(), seconds(SESSION_POLICY.attemptTtl));
      c.var.event.set("auth_step", "login");

      return c.redirect(url.href, 302);
    })

    .get("/callback", onlyAsPage, limitSignIn, async (c) => {
      const state = c.req.query("state");
      const browser = browserOf(c);

      c.var.event.set("auth_step", "callback");

      // Without an ID, sign-out could miss the new session.
      if (state === undefined || !takeLogin(c, state) || browser.ids.length === 0) {
        return signInFailed(c, "state");
      }

      const attempt = await withAuth(c, (auth) =>
        auth.completeLogin(state).pipe(
          Effect.map(Option.some),
          Effect.catchTag("LoginExpired", () => Effect.succeed(Option.none())),
        ),
      );

      if (Option.isNone(attempt)) {
        return signInFailed(c, "expired");
      }

      const outcome = await identityProvider(c.env).completeLogin(
        new URL(c.req.url),
        attempt.value,
        c.var.signal,
      );

      if (!outcome.ok) {
        return signInFailed(c, outcome.reason);
      }

      const user = await userOf(c, signInEnv(c.env), outcome.identity);

      if (Option.isNone(user)) {
        return signInFailed(c, "not-linked");
      }

      const userId = user.value;

      // Before the session, so nobody is signed in without a workspace. No software acts here.
      await runEffect(
        c,
        TenantStore.use((store) => store.openPersonal(userId, null)),
      );

      const token = await withAuth(c, (auth) => auth.startSession({ userId }, browser));

      setCookie(c, SESSION_COOKIE, token, cookieOptions(seconds(SESSION_POLICY.absoluteTimeout)));
      c.var.event.set("user_id", userId);

      // Checked again here, not only at login: the redirect target is always this origin.
      return c.redirect(safeReturnTo(attempt.value.returnTo), 303);
    })

    .post("/logout", onlyFromThisSite, limitSignOut, signOut);
