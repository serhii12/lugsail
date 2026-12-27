import { Redacted } from "effect";
import { type ExecutionContext, Hono } from "hono";

import type { HostEnv } from "../../../hosting/host.ts";
import { FAKE_STRIPE } from "../../../hosting/local-stripe.ts";
import { EMAIL, SIGN_IN } from "../../../settings.ts";
import { type AppDependencies, createApp } from "../app/app.ts";
import { resendEmail } from "../app/email.ts";
import type { AppEnv } from "../app/env.ts";
import { readyJobs } from "../app/jobs.ts";
import { remoteKeyResolver } from "../app/middleware/authenticate.ts";
import { oidcProvider } from "../app/oidc.ts";
import type { PaymentsHost } from "../app/services.ts";
import { createShell } from "../app/shell.ts";
import { signInEnv, type SignInEnv } from "../app/sign-in-env.ts";
import { stripePayments } from "../app/stripe.ts";
import { STRIPE_VERSION } from "../business/orders/live.ts";
import { createFakeIdp } from "./fake-idp.ts";
import { createFakeResend } from "./fake-resend.ts";
import { createFakeStripe } from "./fake-stripe.ts";
import { localPrint, printApi, purchasePages } from "./purchase.ts";
import { localReport, reportApi, reportPages } from "./report.tsx";
import { resultPages } from "./result-page.tsx";
import { workerText } from "./text.ts";

const IDP_PATH = "/__e2e/idp";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

let idp: ReturnType<typeof createFakeIdp> | undefined;

const fakeIdpFor = (env: SignInEnv) => {
  idp ??= createFakeIdp({
    issuer: env.AUTH_ISSUER,
    authorizationEndpoint: `${env.APP_ORIGIN}${IDP_PATH}/authorize`,
    clientId: env.AUTH_CLIENT_ID,
    clientSecret: env.AUTH_CLIENT_SECRET,
  });

  return idp;
};

const fakeProvider = (env: SignInEnv) =>
  oidcProvider(
    {
      issuer: new URL(env.AUTH_ISSUER),
      clientId: env.AUTH_CLIENT_ID,
      clientSecret: Redacted.make(env.AUTH_CLIENT_SECRET),
      redirectUri: new URL("/auth/callback", env.APP_ORIGIN).href,
      idTokenAlgorithm: env.AUTH_ID_TOKEN_ALG,
    },
    fakeIdpFor(env).fetcher,
  );

const resend = createFakeResend();

export const localEmail = resendEmail(
  EMAIL ?? { from: "hello@mail.example.com", replyTo: null },
  resend.send,
);

type FakeStripe = ReturnType<typeof createFakeStripe>;

let stripe: FakeStripe | undefined;

const fakeStripeFor = (env: HostEnv): FakeStripe => {
  stripe ??= createFakeStripe({
    secretKey: env.STRIPE_SECRET_KEY ?? "",
    webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
    version: STRIPE_VERSION,
    payPage: `${env.APP_ORIGIN}/__e2e/stripe/pay/`,
  });

  return stripe;
};

// A sandbox of Stripe takes the place of the fake one when `vp run dev` has its key.
export const localPayments: PaymentsHost = {
  ...stripePayments(),
  layer: (env) =>
    stripePayments(env.STRIPE_API === FAKE_STRIPE ? fakeStripeFor(env).fetcher : undefined).layer(
      env,
    ),
};

export const localJobs = [...readyJobs, localReport, localPrint];

const DATA_PAGES = new Set(["/__e2e/r", "/__e2e/report"]);

const SHOP_PATH = /^\/__e2e\/(?:shop|order|stripe)(?:\.js|\/|$)/u;

// The app of the dev and e2e modes, for the entry of each host. The differences from production, and
// nothing else: sign-in goes to the fake IdP (fake-idp.ts), mounted at /__e2e/idp, which approves at
// once, /__e2e/text answers with text made on the server, /__e2e/r has a page made from data, mail goes
// to the fake Resend (fake-resend.ts), which shows it at /__e2e/mail, payments go to the fake Stripe
// (fake-stripe.ts), with a shop at /__e2e/shop, /__e2e/api/public/reports starts a
// slow job, and the check against bots is off.
// The database, sessions, cookies, CSRF checks, rate limits and files are the real thing.
export const localApp = <E extends HostEnv>(
  host: Omit<AppDependencies<E>, "signIn" | "botCheck">,
) => {
  const dependencies: AppDependencies<E> = {
    ...host,
    signIn:
      SIGN_IN === null ? null : { resolveKey: remoteKeyResolver, identityProvider: fakeProvider },
    botCheck: null,
  };

  const app = createApp(dependencies);

  const pages = createShell(
    dependencies,
    new Hono<AppEnv>().route("/", reportApi).route("/", printApi),
    new Hono<AppEnv>().route("/", resultPages).route("/", reportPages),
  );

  const shopFor = (origin: string, env: E, ctx?: ExecutionContext) =>
    new Hono().route(
      "/__e2e",
      purchasePages(fakeStripeFor(env), async ({ body, signature }) =>
        app.fetch(
          new Request(new URL("/api/stripe/webhook", origin), {
            method: "POST",
            headers: { "stripe-signature": signature },
            body,
          }),
          env,
          ctx,
        ),
      ),
    );

  return {
    fetch: async (request: Request, env: E, ctx?: ExecutionContext): Promise<Response> => {
      const url = new URL(request.url);

      // The fake IdP signs anyone in. This server answers on this machine only.
      if (!LOCAL_HOSTS.has(url.hostname)) {
        return new Response("This server signs anyone in, so it runs on localhost only.", {
          status: 403,
        });
      }

      if (SIGN_IN !== null && url.pathname.startsWith(`${IDP_PATH}/`)) {
        const inner = new URL(url.pathname.slice(IDP_PATH.length) + url.search, url.origin);

        return fakeIdpFor(signInEnv(env)).app.fetch(new Request(inner, request), env, ctx);
      }

      if (url.pathname === "/__e2e/text") {
        return workerText(url);
      }

      if (DATA_PAGES.has(url.pathname)) {
        return pages.fetch(request, env, ctx);
      }

      if (url.pathname.startsWith("/__e2e/api/")) {
        const inner = new URL(url.pathname.slice("/__e2e".length) + url.search, url.origin);

        return pages.fetch(new Request(inner, request), env, ctx);
      }

      if (SHOP_PATH.test(url.pathname)) {
        return shopFor(url.origin, env, ctx).fetch(request, env, ctx);
      }

      if (url.pathname.startsWith("/__e2e/mail")) {
        const inner = new URL(url.pathname.slice("/__e2e/mail".length) || "/", url.origin);

        return resend.pages.fetch(new Request(inner, request));
      }

      return app.fetch(request, env, ctx);
    },
  };
};
