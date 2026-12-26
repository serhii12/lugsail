// app: browser login with OpenID Connect. Browser navigations, not API calls, so these
// routes are not part of AppType. The Worker keeps every token. The browser gets only
// an HttpOnly session cookie.
//
// /auth/login     -> stores state, nonce and PKCE verifier, redirects to the IdP
// /auth/callback  -> checks the state cookie, exchanges the code, starts a session
// /auth/logout    -> same-origin POST only, ends the session
import { Effect, Option, Predicate } from "effect";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import { Auth, type AuthContract, SESSION_POLICY } from "../../business/auth/auth.ts";
import { TenantStore } from "../../business/tenants/tenants.ts";
import {
  cookieOptions,
  isPageOf,
  isSameOriginRequest,
  LOGIN_COOKIE,
  safeReturnTo,
  SESSION_COOKIE,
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

  const token = getCookie(c, SESSION_COOKIE, "host");

  if (token !== undefined) {
    const { "page-user": pageUser } = await c.req.parseBody();
    const principal = await withAuth(c, (auth) => auth.resolveSession(token));

    if (
      Option.isSome(principal) &&
      !(Predicate.isString(pageUser) && isPageOf(principal.value.userId, pageUser))
    ) {
      return c.redirect(SIGN_IN_PATH, 303);
    }

    await withAuth(c, (auth) => auth.endSession(token));
  }

  deleteCookie(c, SESSION_COOKIE, cookieOptions(0));
  // Also drops cached API data in this browser.
  c.header("Clear-Site-Data", '"cookies", "storage"');

  return c.redirect(SIGN_IN_PATH, 303);
};

export const authRoutes = (identityProvider: (env: Env) => IdentityProvider) =>
  new Hono<AppEnv>()
    .get("/login", async (c) => {
      const attempt = await withAuth(c, (auth) =>
        auth.beginLogin(safeReturnTo(c.req.query("returnTo"))),
      );

      const url = await identityProvider(c.env).authorizationUrl(attempt);

      // Binds the login to this browser. Without it, an attacker could finish a login of
      // their own in the victim's browser (login CSRF).
      setCookie(c, LOGIN_COOKIE, attempt.state, cookieOptions(seconds(SESSION_POLICY.attemptTtl)));
      c.var.event.set("auth_step", "login");

      return c.redirect(url.href, 302);
    })

    .get("/callback", async (c) => {
      const state = c.req.query("state");
      const boundState = getCookie(c, LOGIN_COOKIE, "host");

      deleteCookie(c, LOGIN_COOKIE, cookieOptions(0));
      c.var.event.set("auth_step", "callback");

      if (state === undefined || boundState !== state) {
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

      const token = await withAuth(c, (auth) =>
        auth.startSession(outcome.principal, getCookie(c, SESSION_COOKIE, "host")),
      );

      setCookie(c, SESSION_COOKIE, token, cookieOptions(seconds(SESSION_POLICY.absoluteTimeout)));
      c.var.event.set("user_id", userId);

      // Checked again here, not only at login: the redirect target is always this origin.
      return c.redirect(safeReturnTo(attempt.value.returnTo), 303);
    })

    .post("/logout", signOut);
