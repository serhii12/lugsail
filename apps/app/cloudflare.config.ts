import { createHash } from "node:crypto";

import { bindings, defineConfig, triggers } from "cf/config";

import { databaseFor } from "#database/cloudflare/binding";

import { SERVER_PATHS } from "./hosting/host.ts";
import { limitsFor } from "./hosting/limits.ts";
import { LOCAL_SIGN_IN } from "./hosting/local-sign-in.ts";
import { localStripe } from "./hosting/local-stripe.ts";
import { type Mode, modeOf, ORIGINS } from "./hosting/modes.ts";
import {
  BOT_CHECK,
  EMAIL,
  JOB_SCHEDULE,
  PAYMENTS,
  SIGN_IN,
  TELEMETRY_EXPORT,
  TRACE_SAMPLE_RATE,
} from "./settings.ts";
import { STRIPE_ADDRESS } from "./src/server/app/settings-rules.ts";

// Not a valid name, so `cf` refuses to upload this build with any command. Domains would stop only
// `cf deploy`, not a version or a preview.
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

// Any minute works, because a run counts for the time that it was planned for. A new one would move
// the runs of a live app.
export const CRON: Readonly<Record<typeof JOB_SCHEDULE, string>> = {
  "every-minute": "* * * * *",
  hourly: "30 * * * *",
};

export const observabilityWith = (
  { logs, traces }: typeof TELEMETRY_EXPORT,
  traceRate = TRACE_SAMPLE_RATE,
) => ({
  enabled: true,
  // One alert covers a group of failures. A deploy turns it off when only the dashboard has it on.
  issues: { enabled: true },
  // Traces keep the path of a request. The ID of a shared page is in the query string, so this
  // keeps it out.
  redactQueryString: true,
  logs: { enabled: true, persist: true, invocationLogs: true, ...exportTo(logs) },
  traces: { enabled: true, persist: true, headSamplingRate: traceRate, ...exportTo(traces) },
});

// Cloudflare serves these files, and a missing one, for free and without the Worker.
const WORKER_PATHS = SERVER_PATHS.filter((path) => path !== "/assets/*");

type Limiter = keyof ReturnType<typeof limitsFor>;

// Workers on one account that use the same namespace ID share its counters, so the ID comes from
// the name of the app.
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
      // Paths, not an import: Env is inferred from this file, and the type of the entry needs Env.
      // That cycle leaves Env empty.
      entrypoint: local ? "./hosting/cloudflare/e2e-entry.ts" : "./hosting/cloudflare/entry.ts",
      // hosting/cloudflare/build.ts writes the rest of the rules: the addresses of the app and the
      // headers.
      assets: {
        notFoundHandling: "404-page",
        htmlHandling: "auto-trailing-slash",
        runWorkerFirst: local ? [...WORKER_PATHS, "/__e2e/*"] : WORKER_PATHS,
      },
      domains: settings.domains,
      workersDev: false,
      previewUrls: false,
      triggers: [triggers.scheduled({ schedule: CRON[JOB_SCHEDULE] })],
      // One limit for requests and for the cron trigger. Workers Free refuses a Worker with a CPU
      // limit.
      limits: { cpuMs: 30_000, subrequests: 1_000 },
      observability: observabilityWith(TELEMETRY_EXPORT),
      env: {
        ASSETS: bindings.assets(),
        ...signInBindings(SIGN_IN, local),
        ...botCheckBindings(BOT_CHECK && !local),
        ...emailBindings(EMAIL !== null, local),
        ...paymentBindings(PAYMENTS !== null, target),
        // The only origin that may use session cookies.
        APP_ORIGIN: bindings.text(ORIGINS[target]),
        VERSION: bindings.versionMetadata(),
        DB: database.binding,
        ...rateLimitBindings(target),
      },
    },
  };
});
