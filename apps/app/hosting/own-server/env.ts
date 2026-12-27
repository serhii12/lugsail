import { PAYMENTS, SIGN_IN } from "../../settings.ts";
import { isBlank, STRIPE_ADDRESS } from "../../src/server/app/settings-rules.ts";
import type { HostEnv } from "../host.ts";
import { limitsFor } from "../limits.ts";
import { type Mode, ORIGINS } from "../modes.ts";
import { memoryRateLimiter } from "./rate-limiter.ts";

// The secrets that this host hands to the app, by their name in HostEnv. Add a new one here, and to the
// secrets in config/deploy.yml and .kamal/secrets.
export const SECRETS = [
  "AUTH_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
] as const satisfies ReadonlyArray<keyof HostEnv>;

type Secrets = Readonly<Partial<Record<(typeof SECRETS)[number], string>>>;

export interface OwnServerEnv extends HostEnv {
  // The other end of the connection of this request.
  readonly PEER: string | undefined;
}

export interface ServerSettings {
  readonly port: number;
  readonly databaseUrl: string;
  // The certificate of the database server, in PEM.
  readonly databaseCa: string | undefined;
  readonly commit: string;
  // Only those with a value.
  readonly secrets: Secrets;
  // Undefined when nothing collects traces.
  readonly collector: { readonly endpoint: string; readonly service: string } | undefined;
}

const given = (value: string | undefined): string | undefined =>
  isBlank(value) ? undefined : value;

export const readDatabase = (
  env: NodeJS.ProcessEnv,
): Pick<ServerSettings, "databaseUrl" | "databaseCa"> => {
  const databaseUrl = given(env["DATABASE_URL"]);

  if (databaseUrl === undefined) {
    throw new Error("DATABASE_URL has no value.");
  }

  // Kamal writes each line break of a secret as the two characters \n.
  const databaseCa = given(env["DATABASE_CA"])?.replaceAll(String.raw`\n`, "\n");

  return { databaseUrl, databaseCa };
};

// The only reader of the environment of the process, once, at the start.
export const readSettings = (env: NodeJS.ProcessEnv): ServerSettings => {
  const port = Number(given(env["PORT"]) ?? 3000);

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be a number from 0 to 65535.");
  }

  const endpoint = given(env["OTEL_EXPORTER_OTLP_ENDPOINT"]);
  const service = given(env["OTEL_SERVICE_NAME"]) ?? "lugsail";

  return {
    ...readDatabase(env),
    port,
    commit: given(env["GIT_SHA"]) ?? "unknown",
    secrets: Object.fromEntries(
      SECRETS.flatMap((name) => (isBlank(env[name]) ? [] : [[name, env[name]]])),
    ),
    collector: endpoint === undefined ? undefined : { endpoint, service },
  };
};

export const envFor = (
  { commit, secrets }: ServerSettings,
  mode: Mode,
  files: HostEnv["ASSETS"],
): HostEnv => ({
  APP_ORIGIN: ORIGINS[mode],
  VERSION: { id: commit, tag: commit },
  API_LIMITER: memoryRateLimiter(limitsFor(mode).API_LIMITER),
  IP_LIMITER: memoryRateLimiter(limitsFor(mode).IP_LIMITER),
  AUTH_LIMITER: memoryRateLimiter(limitsFor(mode).AUTH_LIMITER),
  ASSETS: files,
  AUTH_ISSUER: SIGN_IN?.issuer,
  AUTH_AUDIENCE: SIGN_IN?.audience,
  AUTH_JWKS_URL: SIGN_IN?.jwksUrl,
  AUTH_CLIENT_ID: SIGN_IN?.clientId,
  AUTH_ID_TOKEN_ALG: SIGN_IN?.idTokenAlgorithm,
  STRIPE_API: PAYMENTS === null ? undefined : STRIPE_ADDRESS,
  ...secrets,
});
