import { bindings, defineConfig, triggers } from "cf/config";

// Infrastructure as code for the app: one Worker serves the API and the client, one origin.
// One file holds every binding, trigger and limit, with types.
// Secrets are declared here, and the deploy job in .github/workflows/ci.yml must send each one.
import { databaseFor } from "#database/binding";

import type { Mode } from "./database/adapter.ts";
import {
  BOT_CHECK,
  EMAIL,
  PAYMENTS,
  SIGN_IN,
  type SignInProvider,
  TELEMETRY_EXPORT,
} from "./settings.ts";

// Paths that reach the Worker. Everything else is a static file. Add the path of each page made
// from data, such as "/r" for /r?id=<id>. /assets/* is here for its cache header (see shell.ts).
const WORKER_PATHS = ["/api/*", "/auth/*", "/assets/*"];

// Modes: production, dev, and e2e, which is for browser tests. The two local modes use
// an entry with a fake IdP, so sign-in needs no account. The rest is as in production.
// Not a valid name, so `cf` refuses to upload this build with any command. Domains would stop
// only `cf deploy`, not a version or a preview.
const NEVER_DEPLOY = "this mode signs anyone in";

const MODES = {
  production: {
    name: "lugsail",
    domains: ["app.example.com"],
    origin: "https://app.example.com",
  },
  dev: {
    name: NEVER_DEPLOY,
    domains: [],
    origin: "http://localhost:5173",
  },
  e2e: {
    name: NEVER_DEPLOY,
    domains: [],
    origin: "http://localhost:4173",
  },
};

// A typo such as "prod" must stop, or it would build the fake sign-in for production. `cf` gives
// no mode when a command only reads the config.
const targetOf = (mode = "production"): Mode => {
  if (mode === "production" || mode === "dev" || mode === "e2e") {
    return mode;
  }

  throw new Error(`Unknown mode "${mode}". Use production, dev or e2e.`);
};

// All of them or none. The local modes replace the provider with the fake one.
const signInBindings = (provider: SignInProvider | null, local: boolean) =>
  provider === null
    ? {}
    : {
        AUTH_ISSUER: bindings.text(local ? "https://idp.e2e/" : provider.issuer),
        AUTH_AUDIENCE: bindings.text(provider.audience),
        AUTH_JWKS_URL: bindings.text(provider.jwksUrl),
        // The Worker is a confidential client, with the code flow and PKCE.
        AUTH_CLIENT_ID: bindings.text(provider.clientId),
        AUTH_CLIENT_SECRET: local ? bindings.text("e2e-client-secret") : bindings.secret(),
        AUTH_ID_TOKEN_ALG: bindings.text(local ? "ES256" : provider.idTokenAlgorithm),
      };

// Off in the local modes: the test keys of Turnstile answer with another hostname and no action.
const botCheckBindings = (on: boolean) => (on ? { TURNSTILE_SECRET_KEY: bindings.secret() } : {});

// The local modes keep the mail and show it at /__e2e/mail.
const emailBindings = (on: boolean, local: boolean) =>
  on || local ? { RESEND_API_KEY: local ? bindings.text("local") : bindings.secret() } : {};

// The local modes have a Stripe of their own, with a page where nobody pays with real money. The dev mode
// talks to a sandbox when the shell has its key and signing secret: docs/deploy.md.
const paymentBindings = (on: boolean, target: Mode) => {
  if (target === "production") {
    const api: string = "https://api.stripe.com";

    return on
      ? {
          STRIPE_API: bindings.text(api),
          STRIPE_SECRET_KEY: bindings.secret(),
          STRIPE_WEBHOOK_SECRET: bindings.secret(),
        }
      : {};
  }

  const { STRIPE_SANDBOX_KEY: key = "", STRIPE_SANDBOX_WEBHOOK_SECRET: secret = "" } = process.env;
  const hasSandbox = target === "dev" && key !== "" && secret !== "";

  const api: string = hasSandbox ? "https://api.stripe.com" : "https://stripe.e2e";

  return {
    STRIPE_API: bindings.text(api),
    STRIPE_SECRET_KEY: bindings.text(hasSandbox ? key : "rk_test_local"),
    STRIPE_WEBHOOK_SECRET: bindings.text(hasSandbox ? secret : "whsec_local"),
  };
};

const exportTo = (names: ReadonlyArray<string> | null) =>
  names === null ? {} : { destinations: [...names] };

// One telemetry stream: structured logs plus traces, stored once in Workers Observability.
// Every request is sampled (rate 1). From 1 Dec 2026, logs are billed: the paid plan
// includes 50 GB ingested and 12 GB-month stored, then $0.25/GB and $0.10/GB-month.
// Lower headSamplingRate when the volume makes that cost matter.
export const observabilityWith = ({ logs, traces }: typeof TELEMETRY_EXPORT) => ({
  enabled: true,
  // Traces keep the path of a request. The ID of a shared page is in the query string, so
  // this line keeps it out. deploy:check asks for it.
  redactQueryString: true,
  logs: { enabled: true, persist: true, invocationLogs: true, ...exportTo(logs) },
  traces: { enabled: true, persist: true, headSamplingRate: 1, ...exportTo(traces) },
});

export default defineConfig(({ mode }) => {
  const target = targetOf(mode);
  const local = target !== "production";
  const settings = MODES[target];
  const database = databaseFor(target);

  // The browser tests all come from one IP, and the counts stay when they run again.
  const perMinute = (limit: number) => ({
    limit: target === "e2e" ? limit * 10 : limit,
    period: 60 as const,
  });

  return {
    worker: {
      ...database.worker,
      name: settings.name,
      compatibilityDate: "2026-12-17",
      // Paths, not an import: Env is inferred from this file, and the entry's type needs Env.
      // With an import that cycle leaves Env empty, depending on the order tsc checks files.
      entrypoint: local ? "./src/server/e2e/entry.ts" : "./src/server/index.ts",
      // An unknown address gets the nearest 404.html. hosting/cloudflare.ts writes the rest
      // of the rules: the addresses of the app, so a reload works, and the headers (CSP). Neither
      // counts for an answer of the Worker.
      assets: {
        notFoundHandling: "404-page",
        htmlHandling: "auto-trailing-slash",
        runWorkerFirst: local ? [...WORKER_PATHS, "/__e2e/*"] : WORKER_PATHS,
      },
      // Only the custom domain serves traffic. No public workers.dev or preview URLs.
      domains: settings.domains,
      workersDev: false,
      previewUrls: false,
      // Runs the jobs that are due.
      triggers: [triggers.scheduled({ schedule: "* * * * *" })],
      // A ceiling on every invocation. A runaway request cannot burn CPU forever. One cron run may take
      // a hundred steps, and each makes several calls. Above 50, this needs Workers Paid.
      limits: { cpuMs: 1_000, subrequests: 1_000 },
      observability: observabilityWith(TELEMETRY_EXPORT),
      env: {
        // The client build, for /assets/*.
        ASSETS: bindings.assets(),
        ...signInBindings(SIGN_IN, local),
        ...botCheckBindings(BOT_CHECK && !local),
        ...emailBindings(EMAIL !== null, local),
        ...paymentBindings(PAYMENTS !== null, target),
        // The only origin that may use session cookies. Also builds the OIDC redirect URI.
        APP_ORIGIN: bindings.text(settings.origin),
        // The deployed version ID goes on every wide event, so a bad deploy is one query away.
        VERSION: bindings.versionMetadata(),
        // Data.
        // One database per mode. An e2e or dev Worker never shares sessions with production.
        DB: database.binding,
        // Edge rate limits, counted by Cloudflare across every instance.
        API_LIMITER: bindings.rateLimit({ namespace: "1001", simple: perMinute(120) }),
        // Per IP, before any auth check: invalid tokens and random cookies count too.
        IP_LIMITER: bindings.rateLimit({ namespace: "1002", simple: perMinute(600) }),
        // Per IP on /auth/*: each login start writes a row.
        AUTH_LIMITER: bindings.rateLimit({ namespace: "1003", simple: perMinute(20) }),
      },
    },
  };
});
