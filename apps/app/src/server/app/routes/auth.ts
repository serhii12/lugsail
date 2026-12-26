// app: browser login with OpenID Connect. Browser navigations, not API calls, so these
// routes are not part of AppType. The Worker keeps every token. The browser gets only
// an HttpOnly session cookie.
//
// /auth/login     -> stores state, nonce and PKCE verifier, redirects to the IdP
// /auth/callback  -> checks the state cookie, exchanges the code, starts a session
// /auth/logout    -> same-origin POST only, ends the session
import { Effect, Option, Predicate } from "effect";
import { type Context, Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";

import { Auth, type AuthContract, SESSION_POLICY } from "../../business/auth/auth.ts";
import { TenantStore } from "../../business/tenants/tenants.ts";
import {
  bindLogin,
  browserOf,
  cookieOptions,
  isPageOf,
  isSameOriginRequest,
  rememberBrowser,
  safeReturnTo,
  SESSION_COOKIE,
  takeLogin,
} from "../browser.ts";
import type { AppEnv } from "../env.ts";
import type { IdentityProvider } from "../oidc.ts";
import { problems } from "../problem.ts";
import { runEffect } from "../run-effect.ts";

const SIGN_IN_PATH = "/signin";

const seconds = (milliseconds: number): number => Math.floor(milliseconds / 1_000);

// The reason goes to the log. The browser learns only that sign-in failed.
const signInFailed = (c: Context<AppEnv>, reason: string) => {
  c.var.event.set("auth_error", reason);

  return c.redirect(`${SIGN_IN_PATH}?error=${reason === "expired" ? "expired" : "failed"}`, 303);
};

const withAuth = <A>(c: Context<AppEnv>, use: (auth: AuthContract) => Effect.Effect<A>) =>
  runEffect(c, Auth.use(use));

const signOut = async (c: Context<AppEnv>) => {
  if (!isSameOriginRequest(c)) {
    c.var.event.set("auth_error", "cross_site");

    return problems.forbidden(c);
  }

  const browser = browserOf(c);
  const { sessionToken } = browser;

  if (sessionToken !== undefined) {
    const { "page-user": pageUser } = await c.req.parseBody();
    const principal = await withAuth(c, (auth) => auth.resolveSession(sessionToken));

    if (
      Option.isSome(principal) &&
      !(Predicate.isString(pageUser) && isPageOf(principal.value.userId, pageUser))
    ) {
      return c.redirect(SIGN_IN_PATH, 303);
    }
  }

  await withAuth(c, (auth) => auth.endSessions(browser));

  deleteCookie(c, SESSION_COOKIE, cookieOptions(0));
  // Not "cookies": that would end a sign-in that is open in another tab.
  c.header("Clear-Site-Data", '"storage"');

  return c.redirect(SIGN_IN_PATH, 303);
};

export const authRoutes = (identityProvider: (env: Env) => IdentityProvider) =>
  new Hono<AppEnv>()
    .get("/login", async (c) => {
      // A picture or a frame on another site could push out the sign-ins that are open here. Old
      // browsers do not send this header.
      if ((c.req.header("sec-fetch-dest") ?? "document") !== "document") {
        c.var.event.set("auth_error", "not_a_page");

        return problems.forbidden(c);
      }

      const attempt = await withAuth(c, (auth) =>
        auth.beginLogin(safeReturnTo(c.req.query("returnTo"))),
      );

      const url = await identityProvider(c.env).authorizationUrl(attempt);

      rememberBrowser(c);
      bindLogin(c, attempt.state, Date.now(), seconds(SESSION_POLICY.attemptTtl));
      c.var.event.set("auth_step", "login");

      return c.redirect(url.href, 302);
    })

    .get("/callback", async (c) => {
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

      const { userId } = outcome.principal;

      // Before the session, so nobody is signed in without a workspace.
      await runEffect(
        c,
        TenantStore.use((store) => store.openPersonal(userId)),
      );

      const token = await withAuth(c, (auth) => auth.startSession(outcome.principal, browser));

      setCookie(c, SESSION_COOKIE, token, cookieOptions(seconds(SESSION_POLICY.absoluteTimeout)));
      c.var.event.set("user_id", userId);

      // Checked again here, not only at login: the redirect target is always this origin.
      return c.redirect(safeReturnTo(attempt.value.returnTo), 303);
    })

    .post("/logout", signOut);
