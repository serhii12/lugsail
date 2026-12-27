import { tracing } from "cloudflare:workers";
import { Redacted } from "effect";
import { type ExecutionContext, Hono } from "hono";

// The Worker entry of the dev and e2e modes. The production entry is src/server/index.ts.
// The differences, and nothing else: sign-in goes to the fake IdP (fake-idp.ts), mounted at
// /__e2e/idp, which approves at once, /__e2e/text answers with text made in the Worker, /__e2e/r has a
// page made from data, payments go to the fake Stripe (fake-stripe.ts), with a shop at /__e2e/shop, mail goes to the fake Resend (fake-resend.ts), which shows it at /__e2e/mail,
// /__e2e/api/public/reports starts a slow job, and the check against bots is off.
// The database, sessions, cookies, CSRF checks, rate limits and assets are the real thing.
import { liveServices } from "#database/composition";

import { EMAIL, SIGN_IN } from "../../../settings.ts";
import { type AppDependencies, createApp } from "../app/app.ts";
import { cloudflareJobs } from "../app/cloudflare-jobs.ts";
import { resendEmail } from "../app/email.ts";
import type { AppEnv } from "../app/env.ts";
import { createJobRunner, readyJobs } from "../app/jobs.ts";
import { remoteKeyResolver } from "../app/middleware/authenticate.ts";
import { oidcProvider } from "../app/oidc.ts";
import type { PaymentsHost } from "../app/services.ts";
import { createShell } from "../app/shell.ts";
import { signInEnv, type SignInEnv } from "../app/sign-in-env.ts";
import { stripePayments } from "../app/stripe.ts";
import { STRIPE_VERSION } from "../business/orders/live.ts";
import { cloudflareTracing } from "../foundation/cloudflare-tracing.ts";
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

type FakeStripe = ReturnType<typeof createFakeStripe>;

let stripe: FakeStripe | undefined;

const fakeStripeFor = (env: Env): FakeStripe => {
  stripe ??= createFakeStripe({
    secretKey: env.STRIPE_SECRET_KEY ?? "",
    webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
    version: STRIPE_VERSION,
    payPage: `${env.APP_ORIGIN}/__e2e/stripe/pay/`,
  });

  return stripe;
};

// A sandbox of Stripe takes the place of the fake one when `vp run dev` has its key.
const payments: PaymentsHost = {
  ...stripePayments(),
  layer: (env) =>
    stripePayments(
      env.STRIPE_API === "https://stripe.e2e" ? fakeStripeFor(env).fetcher : undefined,
    ).layer(env),
};

const host = {
  services: liveServices,
  email: resendEmail(EMAIL ?? { from: "hello@mail.example.com", replyTo: null }, resend.send),
  payments,
  tracing: cloudflareTracing(tracing),
};

const jobs = cloudflareJobs(createJobRunner(host, [...readyJobs, localReport, localPrint]));

const dependencies: AppDependencies = {
  ...host,
  signIn:
    SIGN_IN === null ? null : { resolveKey: remoteKeyResolver, identityProvider: fakeProvider },
  botCheck: null,
  wakeJobs: jobs.wake,
};

const app = createApp(dependencies);

const pages = createShell(
  dependencies,
  new Hono<AppEnv>().route("/", reportApi).route("/", printApi),
  new Hono<AppEnv>().route("/", resultPages).route("/", reportPages),
);

const DATA_PAGES = new Set(["/__e2e/r", "/__e2e/report"]);

const SHOP_PATH = /^\/__e2e\/(?:shop|order|stripe)(?:\.js|\/|$)/u;

const shopFor = (origin: string, env: Env, ctx: ExecutionContext) =>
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

// Explicit parameter types, no `satisfies`: Env is inferred from cloudflare.config.ts.
// Checked in test/server/worker-types.test.ts instead.
export default {
  scheduled: jobs.scheduled,
  fetch: async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);

    // The fake IdP signs anyone in. This Worker answers on this machine only.
    if (!LOCAL_HOSTS.has(url.hostname)) {
      return new Response("This Worker signs anyone in, so it runs on localhost only.", {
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
