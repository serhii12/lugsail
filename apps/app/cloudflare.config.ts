import { createHash } from "node:crypto";

import { bindings, defineConfig, triggers } from "cf/config";

// Infrastructure as code for the app: one Worker serves the API and the client, one origin.
// One file holds every binding, trigger and limit, with types.
// Secrets are declared here, and the deploy job in .github/workflows/ci.yml must send each one.
import { databaseFor } from "#database/cloudflare/binding";

import { SERVER_PATHS } from "./hosting/host.ts";
import { limitsFor } from "./hosting/limits.ts";
import { LOCAL_SIGN_IN } from "./hosting/local-sign-in.ts";
import { localStripe } from "./hosting/local-stripe.ts";
import { type Mode, modeOf, ORIGINS } from "./hosting/modes.ts";
import { BOT_CHECK, EMAIL, PAYMENTS, SIGN_IN, TELEMETRY_EXPORT } from "./settings.ts";
import { STRIPE_ADDRESS } from "./src/server/app/settings-rules.ts";

// Modes: production, dev, and e2e, which is for browser tests. The two local modes use
// an entry with a fake IdP, so sign-in needs no account. The rest is as in production.
// Not a valid name, so `cf` refuses to upload this build with any command. Domains would stop
// only `cf deploy`, not a version or a preview.
const NEVER_DEPLOY = "this mode signs anyone in";

const MODES = {
  production: {
    name: "lugsail",
    domains: ["app.example.com"],
  },
  dev: {
    name: NEVER_DEPLOY,
    domains: [],
  },
  e2e: {
    name: NEVER_DEPLOY,
    domains: [],
  },
};

// Both or none. The local modes replace the providers with the fake one.
const signInBindings = (providers: typeof SIGN_IN, local: boolean) =>
  providers === null
    ? {}
    : {
        AUTH_PROVIDERS: bindings.text(
          local ? LOCAL_SIGN_IN.AUTH_PROVIDERS : JSON.stringify(providers),
        ),
        AUTH_CLIENT_SECRET: local
          ? bindings.text(LOCAL_SIGN_IN.AUTH_CLIENT_SECRET)
          : bindings.secret(),
      };

// Off in the local modes: the test keys of Turnstile answer with another hostname and no action.
const botCheckBindings = (on: boolean) => (on ? { TURNSTILE_SECRET_KEY: bindings.secret() } : {});

// The local modes keep the mail and show it at /__e2e/mail.
const emailBindings = (on: boolean, local: boolean) =>
  on || local ? { RESEND_API_KEY: local ? bindings.text("local") : bindings.secret() } : {};

const paymentBindings = (on: boolean, target: Mode) => {
  if (target !== "production") {
    const local = localStripe(target, process.env);

    return {
      STRIPE_API: bindings.text(local.STRIPE_API),
      STRIPE_SECRET_KEY: bindings.text(local.STRIPE_SECRET_KEY),
      STRIPE_WEBHOOK_SECRET: bindings.text(local.STRIPE_WEBHOOK_SECRET),
    };
  }

  const api: string = STRIPE_ADDRESS;

  return on
    ? {
        STRIPE_API: bindings.text(api),
        STRIPE_SECRET_KEY: bindings.secret(),
        STRIPE_WEBHOOK_SECRET: bindings.secret(),
      }
    : {};
};

const exportTo = (names: ReadonlyArray<string> | null) =>
  names === null ? {} : { destinations: [...names] };

// One telemetry stream: structured logs plus traces, stored once in Workers Observability.
// Every request is sampled (rate 1). From 1 Dec 2026, logs are billed: the paid plan
// includes 50 GB ingested and 10 GB-month stored, then $0.25/GB and $0.10/GB-month.
// Lower headSamplingRate when the volume makes that cost matter.
export const observabilityWith = ({ logs, traces }: typeof TELEMETRY_EXPORT) => ({
  enabled: true,
  // Groups the failures, so that one alert covers them. A deploy turns it off when only the dashboard
  // has it on. deploy:check asks for this and for the logs.
  issues: { enabled: true },
  // Traces keep the path of a request. The ID of a shared page is in the query string, so
  // this line keeps it out. deploy:check asks for it.
  redactQueryString: true,
  logs: { enabled: true, persist: true, invocationLogs: true, ...exportTo(logs) },
  traces: { enabled: true, persist: true, headSamplingRate: 1, ...exportTo(traces) },
});

type Limiter = keyof ReturnType<typeof limitsFor>;

// Workers on one account that use the same namespace ID share its counters. So the ID comes from the
// name of the app: a positive whole number as text, and above the small ones that people pick by hand.
export const rateLimitNamespace = (app: string, limiter: Limiter): string => {
  const hash = createHash("sha256").update(`${app}:${limiter}`).digest();

  return String((hash.readUInt32BE(0) >>> 2) + 10_000);
};

const rateLimitBindings = (target: Mode) => {
  const limits = limitsFor(target);

  const limiter = (name: Limiter) =>
    bindings.rateLimit({
      namespace: rateLimitNamespace(MODES.production.name, name),
      simple: limits[name],
    });

  return {
    API_LIMITER: limiter("API_LIMITER"),
    IP_LIMITER: limiter("IP_LIMITER"),
    AUTH_LIMITER: limiter("AUTH_LIMITER"),
  };
};

export default defineConfig(({ mode }) => {
  const target = modeOf(mode);
  const local = target !== "production";
  const settings = MODES[target];
  const database = databaseFor(target);

  return {
    worker: {
      ...database.worker,
      name: settings.name,
      compatibilityDate: "2026-12-17",
      // Paths, not an import: Env is inferred from this file, and the entry's type needs Env.
      // With an import that cycle leaves Env empty, depending on the order tsc checks files.
      entrypoint: local ? "./hosting/cloudflare/e2e-entry.ts" : "./hosting/cloudflare/entry.ts",
      // An unknown address gets the nearest 404.html. hosting/cloudflare/build.ts writes the rest
      // of the rules: the addresses of the app, so a reload works, and the headers (CSP). Neither
      // counts for an answer of the Worker.
      assets: {
        notFoundHandling: "404-page",
        htmlHandling: "auto-trailing-slash",
        runWorkerFirst: local ? [...SERVER_PATHS, "/__e2e/*"] : [...SERVER_PATHS],
      },
      // Only the custom domain serves traffic. No public workers.dev or preview URLs.
      domains: settings.domains,
      workersDev: false,
      previewUrls: false,
      // Runs the jobs that are due.
      triggers: [triggers.scheduled({ schedule: "* * * * *" })],
      // A ceiling on every invocation. A runaway request cannot burn CPU forever. Cloudflare has one CPU
      // limit for requests and for this cron trigger. One cron run may take a hundred steps, and each
      // makes several calls. Workers Free refuses a Worker with a CPU limit, so deploy:check looks at the plan.
      limits: { cpuMs: 30_000, subrequests: 1_000 },
      observability: observabilityWith(TELEMETRY_EXPORT),
      env: {
        // The client build, for /assets/*.
        ASSETS: bindings.assets(),
        ...signInBindings(SIGN_IN, local),
        ...botCheckBindings(BOT_CHECK && !local),
        ...emailBindings(EMAIL !== null, local),
        ...paymentBindings(PAYMENTS !== null, target),
        // The only origin that may use session cookies. Also builds the OIDC redirect URI.
        APP_ORIGIN: bindings.text(ORIGINS[target]),
        // The deployed version ID goes on every wide event, so a bad deploy is one query away.
        VERSION: bindings.versionMetadata(),
        // Data.
        // One database per mode. An e2e or dev Worker never shares sessions with production.
        DB: database.binding,
        // Edge rate limits, counted by Cloudflare across every instance.
        ...rateLimitBindings(target),
      },
    },
  };
});
